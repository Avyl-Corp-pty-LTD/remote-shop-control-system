begin;
select no_plan();

-- Migration 20261120110000: an Owner may record the device check and activate costing while the shop
-- session is open but not yet trading. Closing still refuses; every other activation rule is unchanged.
-- Shop A: full setup and activation before trading, then trading costs sales at the declared cost.
-- Shop B: a closing session still refuses the device check and activation.

select ok(position('s.state in (''open'',''active'') for update;' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))>0
  and position('s.shop_id=p_shop_id and s.state=''active'' for update;' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))=0,
  'activation accepts an open or active session');
select ok(position('current_session.state not in (''open'',''active'')' in pg_get_functiondef('public.inventory_costing_checkpoint_attest(jsonb)'::regprocedure))>0
  and position('current_session.state<>''active''' in pg_get_functiondef('public.inventory_costing_checkpoint_attest(jsonb)'::regprocedure))=0,
  'the device check accepts an open or active session');
select ok(position('where s.shop_id=p_shop_id and s.state in (''open'',''active'')' in pg_get_functiondef('public.inventory_costing_status_v1(uuid)'::regprocedure))>0
  and position('where s.shop_id=p_shop_id and s.state=''active''' in pg_get_functiondef('public.inventory_costing_status_v1(uuid)'::regprocedure))=0,
  'status treats an open or active session as current');
select ok(position('COSTING_ACTIVATION_REFUSED: OPEN_SESSION' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))>0
  and position('OFFLINE_CHECKPOINT_ATTESTATION_MISSING_OR_STALE' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))>0
  and position('PENDING_OPERATION' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))>0
  and position('RELEASE_NOT_APPROVED' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))>0
  and position('s.state in (''active'',''closing'')' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))>0,
  'activation keeps its other-session, checkpoint, pending-operation and release refusals');
select ok(position('closed_at is not null and current_session.opened_at<=closed_at' in pg_get_functiondef('public.inventory_costing_checkpoint_attest(jsonb)'::regprocedure))>0
  and position('o.state in (''claimed'',''awaiting_dependencies'')' in pg_get_functiondef('public.inventory_costing_checkpoint_attest(jsonb)'::regprocedure))>0,
  'the device check keeps its session-ordering and pending-operation refusals');
select ok((select bool_and(p.prosecdef and p.proowner='postgres'::regrole and p.proconfig @> array['search_path=""']) from pg_proc p
    where p.oid in ('public.inventory_costing_checkpoint_attest(jsonb)'::regprocedure,
      'public.inventory_costing_status_v1(uuid)'::regprocedure,'public.inventory_costing_activate(jsonb)'::regprocedure)),
  'the public functions are still SECURITY DEFINER, postgres-owned, pinned search_path');
select ok((select not p.prosecdef and p.proowner='postgres'::regrole and p.proconfig @> array['search_path=""'] from pg_proc p
    where p.oid='private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure),
  'the private activation core keeps its attributes (invoker, postgres-owned, pinned search_path)');
select ok(has_function_privilege('authenticated','public.inventory_costing_activate(jsonb)','EXECUTE')
  and has_function_privilege('authenticated','public.inventory_costing_checkpoint_attest(jsonb)','EXECUTE')
  and has_function_privilege('authenticated','public.inventory_costing_status_v1(uuid)','EXECUTE')
  and not has_function_privilege('anon','public.inventory_costing_activate(jsonb)','EXECUTE')
  and not has_function_privilege('anon','public.inventory_costing_checkpoint_attest(jsonb)','EXECUTE')
  and not has_function_privilege('anon','public.inventory_costing_status_v1(uuid)','EXECUTE')
  and not has_function_privilege('authenticated','private.cost_activate_shop(uuid,uuid,text,jsonb)','EXECUTE'),
  'grants unchanged: authenticated may call the public functions, anon may not; the core stays private');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('55500000-0000-4000-8000-000000000001','authenticated','authenticated','activate-before-trading-a@example.test','',now(),'{}','{}'),
 ('55500000-0000-4000-8000-000000000002','authenticated','authenticated','activate-before-trading-w@example.test','',now(),'{}','{}'),
 ('55500000-0000-4000-8000-000000000003','authenticated','authenticated','activate-before-trading-b@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('55510000-0000-4000-8000-000000000001','Activate before trading A'),('55510000-0000-4000-8000-000000000002','Activate before trading B');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('55510000-0000-4000-8000-000000000001','55500000-0000-4000-8000-000000000001','owner'),
 ('55510000-0000-4000-8000-000000000001','55500000-0000-4000-8000-000000000002','worker'),
 ('55510000-0000-4000-8000-000000000002','55500000-0000-4000-8000-000000000003','owner');
insert into public.devices(shop_id,id,first_seen_by) values
 ('55510000-0000-4000-8000-000000000001','55530000-0000-4000-8000-000000000001','55500000-0000-4000-8000-000000000001'),
 ('55510000-0000-4000-8000-000000000001','55530000-0000-4000-8000-000000000002','55500000-0000-4000-8000-000000000002'),
 ('55510000-0000-4000-8000-000000000002','55530000-0000-4000-8000-000000000003','55500000-0000-4000-8000-000000000003');

create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.env(n integer, actor uuid, shop uuid, session_id uuid, op_type text, version integer, payload jsonb)
returns jsonb language sql stable security definer as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',('555c0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
    'operationType',op_type,'payloadVersion',version,'shopId',shop,'actorId',actor,
    'deviceId',(select d.id from public.devices d where d.shop_id=shop and d.first_seen_by=actor),'localSequence',n,
    'shopSessionId',session_id,'clientCreatedAt','2026-11-20T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
    'payload',payload,'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id=shop and m.user_id=actor));
$$;
create function pg_temp.a(n integer, actor uuid, op_type text, payload jsonb, version integer default 1) returns jsonb language sql stable as $$
  select pg_temp.env(n,actor,'55510000-0000-4000-8000-000000000001','55520000-0000-4000-8000-000000000001',op_type,version,payload)
$$;
create function pg_temp.b(n integer, op_type text, payload jsonb) returns jsonb language sql stable as $$
  select pg_temp.env(n,'55500000-0000-4000-8000-000000000003','55510000-0000-4000-8000-000000000002','55520000-0000-4000-8000-000000000002',op_type,1,payload)
$$;
create function pg_temp.activation_payload() returns jsonb language sql stable as $$
  select jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
    jsonb_build_object('productId','55540000-0000-4000-8000-000000000001','expectedQuantityThousandths','5000','basis','known','valueMinor','5000','evidence','Supplier invoice'),
    jsonb_build_object('productId','55540000-0000-4000-8000-000000000002','expectedQuantityThousandths','3000','basis','unknown','evidence','Old stock, no receipt')))
$$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;
insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
  values('luna.wac.bounded.v1','TEST ONLY suite 555','pgTAP suite 555') on conflict do nothing;

-- ====================== shop A: set up and activate before trading ======================
set local role authenticated;
select pg_temp.act('55500000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('55520000-0000-4000-8000-000000000001','55510000-0000-4000-8000-000000000001')$$,'A: the Owner opens a session (not trading)');
select lives_ok($$select public.create_product('55540000-0000-4000-8000-000000000001','55510000-0000-4000-8000-000000000001','Paraffin 1L','physical','each','fixed','55550000-0000-4000-8000-000000000001',1500)$$,'A: product Paraffin');
select lives_ok($$select public.create_product('55540000-0000-4000-8000-000000000002','55510000-0000-4000-8000-000000000001','Bread','physical','each','fixed','55550000-0000-4000-8000-000000000002',1500)$$,'A: product Bread');
select is(public.inventory_opening_balance(pg_temp.a(1,'55500000-0000-4000-8000-000000000001','inventory.opening_balance',jsonb_build_object('openingId','55560000-0000-4000-8000-000000000001','lines',jsonb_build_array(
    jsonb_build_object('lineId','55570000-0000-4000-8000-000000000001','productId','55540000-0000-4000-8000-000000000001','quantityThousandths','5000'),
    jsonb_build_object('lineId','55570000-0000-4000-8000-000000000002','productId','55540000-0000-4000-8000-000000000002','quantityThousandths','3000')))))->>'code',
  'opening_recorded','A: opening stock recorded before trading');
select is(public.inventory_costing_declaration_save_v1(pg_temp.a(2,'55500000-0000-4000-8000-000000000001','inventory.costing.declaration_save',
  jsonb_build_object('productId','55540000-0000-4000-8000-000000000001','expectedQuantityThousandths','5000','basis','known','valueMinor','5000','evidence','Supplier invoice','expectedRevisionId',null)))->>'code',
  'declaration_saved','A: known cost declared before trading');
select is(public.inventory_costing_declaration_save_v1(pg_temp.a(3,'55500000-0000-4000-8000-000000000001','inventory.costing.declaration_save',
  jsonb_build_object('productId','55540000-0000-4000-8000-000000000002','expectedQuantityThousandths','3000','basis','unknown','evidence','Old stock, no receipt','expectedRevisionId',null)))->>'code',
  'declaration_saved','A: unknown cost declared before trading');

select is((select (r->>'checkpointReady')||'|'||(r->>'sessionConflict')||'|'||(r->>'state') from (select public.inventory_costing_status_v1('55510000-0000-4000-8000-000000000001') r) x),
  'false|false|BLOCKED','A: before the device check, status reports no checkpoint and no session conflict');
select is(public.inventory_costing_activate(pg_temp.a(4,'55500000-0000-4000-8000-000000000001','inventory.costing.activate',pg_temp.activation_payload()))->>'code',
  'offline_checkpoint_attestation_missing_or_stale','A: activation without a device check is still refused');
select is(public.inventory_costing_checkpoint_attest(pg_temp.a(5,'55500000-0000-4000-8000-000000000001','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',2,'evidence','Owner checked both devices')))->>'code','checkpoint_attested','A: the device check is recorded before trading');
select is((select (r->>'checkpointReady')||'|'||(r->>'sessionConflict') from (select public.inventory_costing_status_v1('55510000-0000-4000-8000-000000000001') r) x),
  'true|false','A: status sees the fresh device check in the open session');
select isnt((select public.inventory_costing_status_v1('55510000-0000-4000-8000-000000000001')->>'state'),'BLOCKED','A: status is no longer blocked by the session');

select pg_temp.act('55500000-0000-4000-8000-000000000002');
select throws_ok($$select public.inventory_costing_activate(pg_temp.a(6,'55500000-0000-4000-8000-000000000002','inventory.costing.activate',pg_temp.activation_payload()))$$,
  '42501','cost activation requires a claimed activation operation of an active Owner','A: a Worker still cannot activate costing');
select pg_temp.act('55500000-0000-4000-8000-000000000001');
select is(public.inventory_costing_activate(pg_temp.a(7,'55500000-0000-4000-8000-000000000001','inventory.costing.activate',pg_temp.activation_payload()))->>'code',
  'costing_activated','A: the Owner activates costing before trading');
reset role;
select is((select state::text from public.shop_sessions where id='55520000-0000-4000-8000-000000000001'),'open','A: activation did not start trading');
select is((select count(*)::integer from public.shop_sessions where shop_id='55510000-0000-4000-8000-000000000001'),1,'A: no other session was created');
select is((select a.shop_session_id from private.inventory_costing_activations a where a.shop_id='55510000-0000-4000-8000-000000000001'),
  '55520000-0000-4000-8000-000000000001'::uuid,'A: the activation is bound to the setup session');
select is((select count(*)::integer from private.inventory_costing_opening_declarations d where d.shop_id='55510000-0000-4000-8000-000000000001'),2,'A: both opening declarations are locked in');

-- Trading starts afterwards; a sale is costed at the declared opening cost.
set local role authenticated;
select pg_temp.act('55500000-0000-4000-8000-000000000001');
select lives_ok($$select public.activate_shop_session('55520000-0000-4000-8000-000000000001')$$,'A: the Owner starts trading after activation');
select pg_temp.act('55500000-0000-4000-8000-000000000002');
select is(public.create_sale(pg_temp.a(8,'55500000-0000-4000-8000-000000000002','sale.create',jsonb_build_object(
    'saleId','555a0000-0000-4000-8000-000000000008',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','555b0000-0000-4000-8000-000000000008','method','cash','amountCents','1500')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','555d0000-0000-4000-8000-000000000008','productId','55540000-0000-4000-8000-000000000001',
      'pricingMode','fixed','quantityThousandths','1000','priceId','55550000-0000-4000-8000-000000000001','expectedLineTotalCents','1500'))),2))->>'state',
  'accepted','A: a Worker sells one Paraffin once trading');
reset role;
select is((select e.cost_state||'|'||round(e.value_minor_numerator/e.value_minor_denominator)::bigint::text from private.inventory_cost_entries e
  join public.inventory_movements m on m.shop_id=e.shop_id and m.id=e.movement_id
  where m.operation_id='555c0000-0000-4000-8000-000000000008' and e.entry_purpose='inventory_movement'),
  'KNOWN|-1000','A: the sale is costed at the declared opening cost (R10.00 per unit)');

-- ====================== shop B: closing still refuses ======================
set local role authenticated;
select pg_temp.act('55500000-0000-4000-8000-000000000003');
select lives_ok($$select public.open_shop_session('55520000-0000-4000-8000-000000000002','55510000-0000-4000-8000-000000000002')$$,'B: the session opens');
reset role;
set local session_replication_role=replica;
update public.shop_sessions set state='closing' where id='55520000-0000-4000-8000-000000000002';
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act('55500000-0000-4000-8000-000000000003');
select is(public.inventory_costing_checkpoint_attest(pg_temp.b(1,'inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Owner checked the device')))->>'code','session_not_active','B: the device check is refused while closing');
select is(public.inventory_costing_activate(pg_temp.b(2,'inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations','[]'::jsonb)))->>'code','session_not_active','B: activation is refused while closing');
select is((select (r->>'checkpointReady')||'|'||(r->>'sessionConflict') from (select public.inventory_costing_status_v1('55510000-0000-4000-8000-000000000002') r) x),
  'false|true','B: status reports the closing session as a conflict, never as current');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id='55510000-0000-4000-8000-000000000002'),0,'B: nothing was activated');

select * from finish();
rollback;
