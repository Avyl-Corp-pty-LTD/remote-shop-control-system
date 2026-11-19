begin;
select no_plan();

-- Per-shop costing activation HOLD (migration 20261119100000): a deny record, enforced under the activation lock.

create function pg_temp.h_act(a uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',a::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',a,'role','authenticated','aud','authenticated')::text,true);
$$;
revoke all on function pg_temp.h_act(uuid) from public; grant execute on function pg_temp.h_act(uuid) to authenticated;
create function pg_temp.h_env(n integer, actor uuid, device uuid, sess uuid, shop uuid, op_type text, payload jsonb)
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',('552c0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'operationType',op_type,'payloadVersion',1,'shopId',shop,
    'actorId',actor,'deviceId',device,'localSequence',n,'shopSessionId',sess,'clientCreatedAt','2026-11-19T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
    'payload',payload,'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id=shop and m.user_id=actor));
$$;
revoke all on function pg_temp.h_env(integer,uuid,uuid,uuid,uuid,text,jsonb) from public; grant execute on function pg_temp.h_env(integer,uuid,uuid,uuid,uuid,text,jsonb) to authenticated;

-- Privileges and shape
select ok(not has_table_privilege('authenticated','private.inventory_costing_shop_holds','select')
  and not has_table_privilege('service_role','private.inventory_costing_shop_holds','insert')
  and not has_table_privilege('anon','private.inventory_costing_shop_holds','select')
  and (select relrowsecurity and relforcerowsecurity from pg_class where oid='private.inventory_costing_shop_holds'::regclass),'the hold table is RLS-protected with no API grants');
select ok(not has_function_privilege('authenticated','private.place_inventory_costing_shop_hold(uuid,text,text,text)','execute')
  and not has_function_privilege('service_role','private.place_inventory_costing_shop_hold(uuid,text,text,text)','execute')
  and not has_function_privilege('authenticated','private.release_inventory_costing_shop_hold(uuid,text,text)','execute')
  and not has_function_privilege('service_role','private.release_inventory_costing_shop_hold(uuid,text,text)','execute'),'no API role can place or release a hold');
select ok((select bool_and(prosecdef and proconfig @> array['search_path=""']) from pg_proc where oid in (
  'private.place_inventory_costing_shop_hold(uuid,text,text,text)'::regprocedure,'private.release_inventory_costing_shop_hold(uuid,text,text)'::regprocedure,
  'private.guard_inventory_costing_shop_hold()'::regprocedure)),'hold functions pin an empty search_path');
select ok(position('pg_advisory_xact_lock(private.cost_gate_key' in pg_get_functiondef('private.place_inventory_costing_shop_hold(uuid,text,text,text)'::regprocedure))
  < position('inventory_costing_shop_holds h' in pg_get_functiondef('private.place_inventory_costing_shop_hold(uuid,text,text,text)'::regprocedure))
  and position('pg_advisory_xact_lock(private.cost_gate_key' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))
  < position('SHOP_ACTIVATION_HELD' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure)),
  'LOCK ORDER: placement and activation both take the per-shop lock before they read holds');
select ok(position('SHOP_ACTIVATION_HELD' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))
  < position('automatic:global-release:' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure)),
  'the hold is checked before any automatic authorization can be minted');

insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
  values ('luna.wac.bounded.v1','TEST-ONLY hold suite','pgTAP 552');
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('55210000-0000-4000-8000-000000000001','authenticated','authenticated','hold-owner-h@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('55200000-0000-4000-8000-000000000001','Hold shop H');
insert into public.shop_memberships(shop_id,user_id,role) values ('55200000-0000-4000-8000-000000000001','55210000-0000-4000-8000-000000000001','owner');
insert into public.devices(shop_id,id,first_seen_by) values ('55200000-0000-4000-8000-000000000001','55230000-0000-4000-8000-000000000001','55210000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.h_act('55210000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('55220000-0000-4000-8000-000000000001','55200000-0000-4000-8000-000000000001')$$,'shop H: prior session opens');
select lives_ok($$select public.activate_shop_session('55220000-0000-4000-8000-000000000001')$$,'shop H: prior session activates');
select lives_ok($$select public.begin_shop_closing('55220000-0000-4000-8000-000000000001')$$,'shop H: prior session begins closing');
select lives_ok($$select public.close_shop_session('55220000-0000-4000-8000-000000000001')$$,'shop H: prior session closes');
select lives_ok($$select public.open_shop_session('55220000-0000-4000-8000-000000000011','55200000-0000-4000-8000-000000000001')$$,'shop H: fresh session opens');
select lives_ok($$select public.activate_shop_session('55220000-0000-4000-8000-000000000011')$$,'shop H: fresh session activates');
select lives_ok($$select public.create_product('55240000-0000-4000-8000-000000000001','55200000-0000-4000-8000-000000000001','Hold product H','physical','each','fixed','55250000-0000-4000-8000-000000000001',1000)$$,'shop H: product');
select is(public.inventory_opening_balance(pg_temp.h_env(111,'55210000-0000-4000-8000-000000000001','55230000-0000-4000-8000-000000000001','55220000-0000-4000-8000-000000000011','55200000-0000-4000-8000-000000000001','inventory.opening_balance',
  jsonb_build_object('openingId','55261000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','55271000-0000-4000-8000-000000000001','productId','55240000-0000-4000-8000-000000000001','quantityThousandths','3000')))))->>'code','opening_recorded','shop H: opening stock');
select is(public.inventory_costing_declaration_save_v1(pg_temp.h_env(112,'55210000-0000-4000-8000-000000000001','55230000-0000-4000-8000-000000000001','55220000-0000-4000-8000-000000000011','55200000-0000-4000-8000-000000000001','inventory.costing.declaration_save',
  jsonb_build_object('productId','55240000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record','expectedRevisionId',null)))->>'code','declaration_saved','shop H: declaration saved');
select is(public.inventory_costing_checkpoint_attest(pg_temp.h_env(113,'55210000-0000-4000-8000-000000000001','55230000-0000-4000-8000-000000000001','55220000-0000-4000-8000-000000000011','55200000-0000-4000-8000-000000000001','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Owner checked the known device')))->>'code','checkpoint_attested','shop H: device check attested');
reset role;
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('55210000-0000-4000-8000-000000000002','authenticated','authenticated','hold-owner-f@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('55200000-0000-4000-8000-000000000002','Hold shop F');
insert into public.shop_memberships(shop_id,user_id,role) values ('55200000-0000-4000-8000-000000000002','55210000-0000-4000-8000-000000000002','owner');
insert into public.devices(shop_id,id,first_seen_by) values ('55200000-0000-4000-8000-000000000002','55230000-0000-4000-8000-000000000002','55210000-0000-4000-8000-000000000002');
set local role authenticated;
select pg_temp.h_act('55210000-0000-4000-8000-000000000002');
select lives_ok($$select public.open_shop_session('55220000-0000-4000-8000-000000000002','55200000-0000-4000-8000-000000000002')$$,'shop F: prior session opens');
select lives_ok($$select public.activate_shop_session('55220000-0000-4000-8000-000000000002')$$,'shop F: prior session activates');
select lives_ok($$select public.begin_shop_closing('55220000-0000-4000-8000-000000000002')$$,'shop F: prior session begins closing');
select lives_ok($$select public.close_shop_session('55220000-0000-4000-8000-000000000002')$$,'shop F: prior session closes');
select lives_ok($$select public.open_shop_session('55220000-0000-4000-8000-000000000021','55200000-0000-4000-8000-000000000002')$$,'shop F: fresh session opens');
select lives_ok($$select public.activate_shop_session('55220000-0000-4000-8000-000000000021')$$,'shop F: fresh session activates');
select lives_ok($$select public.create_product('55240000-0000-4000-8000-000000000002','55200000-0000-4000-8000-000000000002','Hold product F','physical','each','fixed','55250000-0000-4000-8000-000000000002',1000)$$,'shop F: product');
select is(public.inventory_opening_balance(pg_temp.h_env(121,'55210000-0000-4000-8000-000000000002','55230000-0000-4000-8000-000000000002','55220000-0000-4000-8000-000000000021','55200000-0000-4000-8000-000000000002','inventory.opening_balance',
  jsonb_build_object('openingId','55262000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','55272000-0000-4000-8000-000000000001','productId','55240000-0000-4000-8000-000000000002','quantityThousandths','3000')))))->>'code','opening_recorded','shop F: opening stock');
select is(public.inventory_costing_declaration_save_v1(pg_temp.h_env(122,'55210000-0000-4000-8000-000000000002','55230000-0000-4000-8000-000000000002','55220000-0000-4000-8000-000000000021','55200000-0000-4000-8000-000000000002','inventory.costing.declaration_save',
  jsonb_build_object('productId','55240000-0000-4000-8000-000000000002','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record','expectedRevisionId',null)))->>'code','declaration_saved','shop F: declaration saved');
select is(public.inventory_costing_checkpoint_attest(pg_temp.h_env(123,'55210000-0000-4000-8000-000000000002','55230000-0000-4000-8000-000000000002','55220000-0000-4000-8000-000000000021','55200000-0000-4000-8000-000000000002','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Owner checked the known device')))->>'code','checkpoint_attested','shop F: device check attested');
reset role;
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('55210000-0000-4000-8000-000000000003','authenticated','authenticated','hold-owner-x@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('55200000-0000-4000-8000-000000000003','Hold shop X');
insert into public.shop_memberships(shop_id,user_id,role) values ('55200000-0000-4000-8000-000000000003','55210000-0000-4000-8000-000000000003','owner');
insert into public.devices(shop_id,id,first_seen_by) values ('55200000-0000-4000-8000-000000000003','55230000-0000-4000-8000-000000000003','55210000-0000-4000-8000-000000000003');
set local role authenticated;
select pg_temp.h_act('55210000-0000-4000-8000-000000000003');
select lives_ok($$select public.open_shop_session('55220000-0000-4000-8000-000000000003','55200000-0000-4000-8000-000000000003')$$,'shop X: prior session opens');
select lives_ok($$select public.activate_shop_session('55220000-0000-4000-8000-000000000003')$$,'shop X: prior session activates');
select lives_ok($$select public.begin_shop_closing('55220000-0000-4000-8000-000000000003')$$,'shop X: prior session begins closing');
select lives_ok($$select public.close_shop_session('55220000-0000-4000-8000-000000000003')$$,'shop X: prior session closes');
select lives_ok($$select public.open_shop_session('55220000-0000-4000-8000-000000000031','55200000-0000-4000-8000-000000000003')$$,'shop X: fresh session opens');
select lives_ok($$select public.activate_shop_session('55220000-0000-4000-8000-000000000031')$$,'shop X: fresh session activates');
select lives_ok($$select public.create_product('55240000-0000-4000-8000-000000000003','55200000-0000-4000-8000-000000000003','Hold product X','physical','each','fixed','55250000-0000-4000-8000-000000000003',1000)$$,'shop X: product');
select is(public.inventory_opening_balance(pg_temp.h_env(131,'55210000-0000-4000-8000-000000000003','55230000-0000-4000-8000-000000000003','55220000-0000-4000-8000-000000000031','55200000-0000-4000-8000-000000000003','inventory.opening_balance',
  jsonb_build_object('openingId','55263000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','55273000-0000-4000-8000-000000000001','productId','55240000-0000-4000-8000-000000000003','quantityThousandths','3000')))))->>'code','opening_recorded','shop X: opening stock');
select is(public.inventory_costing_declaration_save_v1(pg_temp.h_env(132,'55210000-0000-4000-8000-000000000003','55230000-0000-4000-8000-000000000003','55220000-0000-4000-8000-000000000031','55200000-0000-4000-8000-000000000003','inventory.costing.declaration_save',
  jsonb_build_object('productId','55240000-0000-4000-8000-000000000003','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record','expectedRevisionId',null)))->>'code','declaration_saved','shop X: declaration saved');
select is(public.inventory_costing_checkpoint_attest(pg_temp.h_env(133,'55210000-0000-4000-8000-000000000003','55230000-0000-4000-8000-000000000003','55220000-0000-4000-8000-000000000031','55200000-0000-4000-8000-000000000003','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Owner checked the known device')))->>'code','checkpoint_attested','shop X: device check attested');
reset role;

-- Place a hold on shop H only
select is(private.place_inventory_costing_shop_hold('55200000-0000-4000-8000-000000000001','luna.wac.bounded.v1','Operational review requested by support','AVYL support')->>'held','true','a hold is placed on shop H');
select is(private.place_inventory_costing_shop_hold('55200000-0000-4000-8000-000000000001','luna.wac.bounded.v1','again','AVYL support')->>'replayed','true','placing it again replays and does not stack');
select is((select count(*)::integer from private.inventory_costing_shop_holds where shop_id='55200000-0000-4000-8000-000000000001' and released_at is null),1,'exactly one unreleased hold');
select throws_ok($$select private.place_inventory_costing_shop_hold('55200000-0000-4000-8000-000000000001','luna.wac.v0','x','y')$$,'CA001',null,'an unsupported contract version is refused');
select throws_ok($$select private.place_inventory_costing_shop_hold('55200000-0000-4000-8000-0000000000ff','luna.wac.bounded.v1','x','y')$$,'CA001',null,'an unknown shop is refused');
set local role authenticated;
select pg_temp.h_act('55210000-0000-4000-8000-000000000001');
select is((public.inventory_costing_status_v1('55200000-0000-4000-8000-000000000001')->>'state'),'AWAITING_AUTHORIZATION','HOLD: status reports the shop as not released');
reset role;
set local role authenticated;
select pg_temp.h_act('55210000-0000-4000-8000-000000000002');
select is((public.inventory_costing_status_v1('55200000-0000-4000-8000-000000000002')->>'state'),'READY','an unheld shop with a device check is READY');
reset role;
set local role authenticated;
select pg_temp.h_act('55210000-0000-4000-8000-000000000001');
select is(public.inventory_costing_activate(pg_temp.h_env(190,'55210000-0000-4000-8000-000000000001','55230000-0000-4000-8000-000000000001','55220000-0000-4000-8000-000000000011','55200000-0000-4000-8000-000000000001','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object(
    'productId','55240000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record')))))->>'code','shop_activation_held','HOLD: activation is refused with the accurate code');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id='55200000-0000-4000-8000-000000000001'),0,'HOLD: nothing was activated');
select is((select count(*)::integer from private.inventory_costing_shop_release_authorizations where shop_id='55200000-0000-4000-8000-000000000001'),0,'HOLD: no authorization was minted');
select is((select o.result_code from public.operations o where o.shop_id='55200000-0000-4000-8000-000000000001' and o.operation_type='inventory.costing.activate'),'shop_activation_held','HOLD: the operation record states the true reason');

-- A hold on H has no effect on shop F
set local role authenticated;
select pg_temp.h_act('55210000-0000-4000-8000-000000000002');
select is(public.inventory_costing_activate(pg_temp.h_env(290,'55210000-0000-4000-8000-000000000002','55230000-0000-4000-8000-000000000002','55220000-0000-4000-8000-000000000021','55200000-0000-4000-8000-000000000002','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object(
    'productId','55240000-0000-4000-8000-000000000002','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record')))))->>'code','costing_activated','NO CROSS-SHOP EFFECT: shop F still activates by default');
reset role;
select is((select count(*)::integer from private.inventory_costing_shop_holds where shop_id='55200000-0000-4000-8000-000000000002'),0,'shop F never had a hold');
select is(private.place_inventory_costing_shop_hold('55200000-0000-4000-8000-000000000002','luna.wac.bounded.v1','late','AVYL support')->>'reason','already_active','a hold on an already active shop records nothing');
select is((select count(*)::integer from private.inventory_costing_shop_holds where shop_id='55200000-0000-4000-8000-000000000002'),0,'and leaves no row behind');

-- Append-only enforcement
select throws_ok($$update private.inventory_costing_shop_holds set reason='edited' where shop_id='55200000-0000-4000-8000-000000000001'$$,'42501',null,'a hold reason cannot be edited');
select throws_ok($$update private.inventory_costing_shop_holds set shop_id='55200000-0000-4000-8000-000000000003' where shop_id='55200000-0000-4000-8000-000000000001'$$,'42501',null,'a hold cannot be moved to another shop');
select throws_ok($$delete from private.inventory_costing_shop_holds$$,'42501',null,'holds cannot be deleted');
select throws_ok($$truncate private.inventory_costing_shop_holds$$,'42501',null,'holds cannot be truncated');
select throws_ok($$update private.inventory_costing_shop_holds set released_at=now() where shop_id='55200000-0000-4000-8000-000000000001'$$,'23514',null,'a release without who and why violates the audit constraint');
select throws_ok($$select private.release_inventory_costing_shop_hold(gen_random_uuid(),'ok','AVYL support')$$,'CA001',null,'an unknown hold cannot be released');
select throws_ok($$select private.release_inventory_costing_shop_hold((select hold_id from private.inventory_costing_shop_holds where shop_id='55200000-0000-4000-8000-000000000001'),'  ','AVYL support')$$,'23514',null,'a blank release reason is refused');

-- Release restores the default path, with accurate provenance
select is(private.release_inventory_costing_shop_hold((select hold_id from private.inventory_costing_shop_holds where shop_id='55200000-0000-4000-8000-000000000001'),'Review complete','AVYL support')->>'released','true','the hold is released');
select is(private.release_inventory_costing_shop_hold((select hold_id from private.inventory_costing_shop_holds where shop_id='55200000-0000-4000-8000-000000000001'),'Review complete','AVYL support')->>'replayed','true','releasing again replays');
select throws_ok($$update private.inventory_costing_shop_holds set release_reason='rewritten' where shop_id='55200000-0000-4000-8000-000000000001'$$,'42501',null,'a released hold is frozen');
set local role authenticated;
select pg_temp.h_act('55210000-0000-4000-8000-000000000001');
select is((public.inventory_costing_status_v1('55200000-0000-4000-8000-000000000001')->>'state'),'READY','RELEASE: status returns to READY');
reset role;
set local role authenticated;
select pg_temp.h_act('55210000-0000-4000-8000-000000000001');
select is(public.inventory_costing_activate(pg_temp.h_env(191,'55210000-0000-4000-8000-000000000001','55230000-0000-4000-8000-000000000001','55220000-0000-4000-8000-000000000011','55200000-0000-4000-8000-000000000001','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object(
    'productId','55240000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record')))))->>'code','costing_activated','RELEASE: the Owner activates without any AVYL approval step');
reset role;
select is((select a.approval_reference from private.inventory_costing_shop_release_consumptions c join private.inventory_costing_shop_release_authorizations a using(authorization_id) where a.shop_id='55200000-0000-4000-8000-000000000001'),
  'automatic:global-release:luna.wac.bounded.v1','RELEASE: the audit trail shows the automatic path');
select is((select count(*)::integer from private.inventory_costing_shop_holds where shop_id='55200000-0000-4000-8000-000000000001'),1,'the released hold stays on record');

-- A hold on one contract does not affect the shop's other shops or an already placed activation; hold for shop X blocks a DIRECT authorization too
select private.issue_inventory_costing_shop_authorization('55200000-0000-4000-8000-000000000003','luna.wac.bounded.v1','TEST-ONLY direct authorization','pgTAP 552');
select is(private.place_inventory_costing_shop_hold('55200000-0000-4000-8000-000000000003','luna.wac.bounded.v1','Direct authorization present','AVYL support')->>'held','true','a hold is placed on shop X, which has a direct authorization');
set local role authenticated;
select pg_temp.h_act('55210000-0000-4000-8000-000000000003');
select is(public.inventory_costing_activate(pg_temp.h_env(390,'55210000-0000-4000-8000-000000000003','55230000-0000-4000-8000-000000000003','55220000-0000-4000-8000-000000000031','55200000-0000-4000-8000-000000000003','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object(
    'productId','55240000-0000-4000-8000-000000000003','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record')))))->>'code','shop_activation_held','HOLD blocks a direct authorization as well');
reset role;
select is((select count(*)::integer from private.inventory_costing_shop_release_consumptions c join private.inventory_costing_shop_release_authorizations a using(authorization_id) where a.shop_id='55200000-0000-4000-8000-000000000003'),0,'and consumes nothing');

select * from finish();
rollback;
