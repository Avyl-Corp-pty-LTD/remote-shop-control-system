begin;
select no_plan();

-- Automatic costing release (migration 20261117100000): with the global contract approval in place an
-- Owner can activate without any per-shop AVYL authorization row, and every other safeguard still holds.

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54310000-0000-4000-8000-000000000001','authenticated','authenticated','ar-owner-a@example.test','',now(),'{}','{}'),
 ('54310000-0000-4000-8000-000000000002','authenticated','authenticated','ar-owner-b@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('54300000-0000-4000-8000-000000000001','Automatic release shop A'),
 ('54300000-0000-4000-8000-000000000002','Automatic release shop B');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('54300000-0000-4000-8000-000000000001','54310000-0000-4000-8000-000000000001','owner'),
 ('54300000-0000-4000-8000-000000000002','54310000-0000-4000-8000-000000000002','owner');
insert into public.devices(shop_id,id,first_seen_by) values
 ('54300000-0000-4000-8000-000000000001','54330000-0000-4000-8000-000000000001','54310000-0000-4000-8000-000000000001'),
 ('54300000-0000-4000-8000-000000000002','54330000-0000-4000-8000-000000000002','54310000-0000-4000-8000-000000000002');
create function pg_temp.ar_act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.ar_env(n integer, actor uuid, device uuid, session_id uuid, shop uuid, op_type text, payload jsonb)
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',('543c0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
    'operationType',op_type,'payloadVersion',1,'shopId',shop,
    'actorId',actor,'deviceId',device,'localSequence',n,'shopSessionId',session_id,
    'clientCreatedAt','2026-11-17T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
    'payload',payload,'actorMembershipId',(select m.id from public.shop_memberships m
      where m.shop_id=shop and m.user_id=actor));
$$;
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('54320000-0000-4000-8000-000000000001','54300000-0000-4000-8000-000000000001')$$,'shop A: prior session opens');
select lives_ok($$select public.activate_shop_session('54320000-0000-4000-8000-000000000001')$$,'shop A: prior session activates');
select lives_ok($$select public.begin_shop_closing('54320000-0000-4000-8000-000000000001')$$,'shop A: prior session begins closing');
select lives_ok($$select public.close_shop_session('54320000-0000-4000-8000-000000000001')$$,'shop A: prior session closes');
select lives_ok($$select public.open_shop_session('54320000-0000-4000-8000-000000000011','54300000-0000-4000-8000-000000000001')$$,'shop A: fresh session opens');
select lives_ok($$select public.activate_shop_session('54320000-0000-4000-8000-000000000011')$$,'shop A: fresh session activates');
select lives_ok($$select public.create_product('54340000-0000-4000-8000-000000000001','54300000-0000-4000-8000-000000000001','Automatic release product A','physical','each','fixed','54350000-0000-4000-8000-000000000001',1000)$$,'shop A: product is created');
select is(public.inventory_opening_balance(pg_temp.ar_env(11,'54310000-0000-4000-8000-000000000001','54330000-0000-4000-8000-000000000001','54320000-0000-4000-8000-000000000011','54300000-0000-4000-8000-000000000001','inventory.opening_balance',
  jsonb_build_object('openingId','54360010-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','54370010-0000-4000-8000-000000000001','productId','54340000-0000-4000-8000-000000000001','quantityThousandths','3000')))))->>'code',
  'opening_recorded','shop A: opening stock is recorded');
reset role;
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000002');
select lives_ok($$select public.open_shop_session('54320000-0000-4000-8000-000000000002','54300000-0000-4000-8000-000000000002')$$,'shop B: prior session opens');
select lives_ok($$select public.activate_shop_session('54320000-0000-4000-8000-000000000002')$$,'shop B: prior session activates');
select lives_ok($$select public.begin_shop_closing('54320000-0000-4000-8000-000000000002')$$,'shop B: prior session begins closing');
select lives_ok($$select public.close_shop_session('54320000-0000-4000-8000-000000000002')$$,'shop B: prior session closes');
select lives_ok($$select public.open_shop_session('54320000-0000-4000-8000-000000000012','54300000-0000-4000-8000-000000000002')$$,'shop B: fresh session opens');
select lives_ok($$select public.activate_shop_session('54320000-0000-4000-8000-000000000012')$$,'shop B: fresh session activates');
select lives_ok($$select public.create_product('54340000-0000-4000-8000-000000000002','54300000-0000-4000-8000-000000000002','Automatic release product B','physical','each','fixed','54350000-0000-4000-8000-000000000002',1000)$$,'shop B: product is created');
select is(public.inventory_opening_balance(pg_temp.ar_env(21,'54310000-0000-4000-8000-000000000002','54330000-0000-4000-8000-000000000002','54320000-0000-4000-8000-000000000012','54300000-0000-4000-8000-000000000002','inventory.opening_balance',
  jsonb_build_object('openingId','54360020-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','54370020-0000-4000-8000-000000000001','productId','54340000-0000-4000-8000-000000000002','quantityThousandths','3000')))))->>'code',
  'opening_recorded','shop B: opening stock is recorded');
reset role;
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000001');
select is(public.inventory_costing_declaration_save_v1(pg_temp.ar_env(41,'54310000-0000-4000-8000-000000000001','54330000-0000-4000-8000-000000000001','54320000-0000-4000-8000-000000000011','54300000-0000-4000-8000-000000000001','inventory.costing.declaration_save',
  jsonb_build_object('productId','54340000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000','basis','known','valueMinor','600',
    'evidence','Verified opening receipt record','expectedRevisionId',null)))->>'code','declaration_saved','shop A: declaration is saved');
select is(public.inventory_costing_checkpoint_attest(pg_temp.ar_env(42,'54310000-0000-4000-8000-000000000001','54330000-0000-4000-8000-000000000001','54320000-0000-4000-8000-000000000011','54300000-0000-4000-8000-000000000001','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Owner checked the known device')))->>'code','checkpoint_attested','shop A: device check is attested');
reset role;
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000002');
select is(public.inventory_costing_checkpoint_attest(pg_temp.ar_env(52,'54310000-0000-4000-8000-000000000002','54330000-0000-4000-8000-000000000002','54320000-0000-4000-8000-000000000012','54300000-0000-4000-8000-000000000002','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Owner checked the known device')))->>'code','checkpoint_attested','shop B: device check is attested');
reset role;

select is((select count(*)::integer from private.inventory_costing_shop_release_authorizations),0,'no authorization exists before any activation attempt');

-- 1. Without the global contract approval nothing can activate, automatic or not.
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000001');
select is(public.inventory_costing_activate(pg_temp.ar_env(31,'54310000-0000-4000-8000-000000000001','54330000-0000-4000-8000-000000000001','54320000-0000-4000-8000-000000000011','54300000-0000-4000-8000-000000000001','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object(
    'productId','54340000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record')))))->>'code',
  'global_release_not_approved','without the global approval activation is refused');
select is((public.inventory_costing_status_v1('54300000-0000-4000-8000-000000000001')->>'state'),'NOT_RELEASED','status reports NOT_RELEASED without the global approval');
reset role;
select is((select count(*)::integer from private.inventory_costing_shop_release_authorizations),0,'a refused activation mints no authorization');

-- 2. The global approval is the only AVYL step. No per-shop authorization is issued anywhere below.
insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
  values('luna.wac.bounded.v1','TEST ONLY suite 543','pgTAP suite 543');
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000001');
select is((public.inventory_costing_status_v1('54300000-0000-4000-8000-000000000001')->>'shopAuthorizationAvailable')::boolean,true,
  'status reports the shop authorization as available once the global approval exists');
select is((public.inventory_costing_status_v1('54300000-0000-4000-8000-000000000001')->>'state'),'READY','status is READY with costs, session, checkpoint and global approval');
reset role;

-- 3. A preflight refusal (shop B has a checkpoint but no declaration) must leave nothing behind.
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000002');
select is((public.inventory_costing_status_v1('54300000-0000-4000-8000-000000000002')->>'state'),'PREPARING','shop B without a declaration is PREPARING, not READY');
select is(public.inventory_costing_activate(pg_temp.ar_env(32,'54310000-0000-4000-8000-000000000002','54330000-0000-4000-8000-000000000002','54320000-0000-4000-8000-000000000012','54300000-0000-4000-8000-000000000002','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations','[]'::jsonb)))->>'code',
  'declaration_missing','a missing declaration still refuses activation');
reset role;
select is((select count(*)::integer from private.inventory_costing_shop_release_authorizations where shop_id='54300000-0000-4000-8000-000000000002'),0,
  'the refused activation did not leave a minted authorization behind');
select is((select count(*)::integer from private.inventory_costing_activations where shop_id='54300000-0000-4000-8000-000000000002'),0,'the refused shop is not activated');

-- 4. Shop A activates automatically.
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000001');
select is(public.inventory_costing_activate(pg_temp.ar_env(33,'54310000-0000-4000-8000-000000000001','54330000-0000-4000-8000-000000000001','54320000-0000-4000-8000-000000000011','54300000-0000-4000-8000-000000000001','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object(
    'productId','54340000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record')))))->>'code',
  'costing_activated','the Owner activates without any per-shop AVYL authorization');
select is((public.inventory_costing_status_v1('54300000-0000-4000-8000-000000000001')->>'state'),'ACTIVE','status reports ACTIVE after activation');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id='54300000-0000-4000-8000-000000000001'),1,'exactly one activation exists');
select is((select count(*)::integer from private.inventory_costing_shop_release_authorizations where shop_id='54300000-0000-4000-8000-000000000001'),1,
  'exactly one automatic authorization was recorded');
select is((select a.approval_reference||'|'||a.authorized_by from private.inventory_costing_shop_release_authorizations a where a.shop_id='54300000-0000-4000-8000-000000000001'),
  'automatic:global-release:luna.wac.bounded.v1|LUNA automatic release (global contract approval)',
  'provenance shows the authorization came from the automatic path');
select is((select count(*)::integer from private.inventory_costing_shop_release_consumptions c
  join private.inventory_costing_shop_release_authorizations a using (authorization_id) where a.shop_id='54300000-0000-4000-8000-000000000001'),1,
  'the automatic authorization is consumed in the same transaction as the activation');
select is((select row(a.activated_by,a.shop_session_id,a.operation_id)::text from private.inventory_costing_activations a where a.shop_id='54300000-0000-4000-8000-000000000001'),
  row('54310000-0000-4000-8000-000000000001'::uuid,'54320000-0000-4000-8000-000000000011'::uuid,'543c0000-0000-4000-8000-000000000033'::uuid)::text,
  'activation provenance records the authenticated Owner, session and operation');

-- 5. Activation stays irreversible and single-use.
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000001');
select isnt(public.inventory_costing_activate(pg_temp.ar_env(34,'54310000-0000-4000-8000-000000000001','54330000-0000-4000-8000-000000000001','54320000-0000-4000-8000-000000000011','54300000-0000-4000-8000-000000000001','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object(
    'productId','54340000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record')))))->>'code',
  'costing_activated','a second activation of the same shop does not succeed');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id='54300000-0000-4000-8000-000000000001'),1,'still exactly one activation');
select is((select count(*)::integer from private.inventory_costing_shop_release_authorizations where shop_id='54300000-0000-4000-8000-000000000001'),1,
  'no second authorization is minted for an already activated shop');

-- 6. The manual issuer is unchanged and still restricted to a trusted maintenance session.
select ok(not has_function_privilege('authenticated','private.issue_inventory_costing_shop_authorization(uuid,text,text,text,timestamp with time zone,timestamp with time zone)','EXECUTE'),
  'application roles still cannot call the manual authorization issuer');
select ok((select not has_table_privilege('authenticated','private.inventory_costing_shop_release_authorizations','INSERT')
  and not has_table_privilege('service_role','private.inventory_costing_shop_release_authorizations','INSERT')),
  'application roles still cannot write authorizations directly');


-- 7. Authorization time-window guards (authorized_at <= now() and expires_at > now()). With the automatic release a direct
-- row that is outside its window must be IGNORED (the activation mints its own row), and a row inside it must be the one consumed.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54310000-0000-4000-8000-000000000003','authenticated','authenticated','ar-owner-c@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('54300000-0000-4000-8000-000000000003','Time window shop C');
insert into public.shop_memberships(shop_id,user_id,role) values ('54300000-0000-4000-8000-000000000003','54310000-0000-4000-8000-000000000003','owner');
insert into public.devices(shop_id,id,first_seen_by) values ('54300000-0000-4000-8000-000000000003','54330000-0000-4000-8000-000000000003','54310000-0000-4000-8000-000000000003');
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000003');
select lives_ok($$select public.open_shop_session('54320000-0000-4000-8000-000000000003','54300000-0000-4000-8000-000000000003')$$,'shop C: prior session opens');
select lives_ok($$select public.activate_shop_session('54320000-0000-4000-8000-000000000003')$$,'shop C: prior session activates');
select lives_ok($$select public.begin_shop_closing('54320000-0000-4000-8000-000000000003')$$,'shop C: prior session begins closing');
select lives_ok($$select public.close_shop_session('54320000-0000-4000-8000-000000000003')$$,'shop C: prior session closes');
select lives_ok($$select public.open_shop_session('54320000-0000-4000-8000-000000000031','54300000-0000-4000-8000-000000000003')$$,'shop C: fresh session opens');
select lives_ok($$select public.activate_shop_session('54320000-0000-4000-8000-000000000031')$$,'shop C: fresh session activates');
select lives_ok($$select public.create_product('54340000-0000-4000-8000-000000000003','54300000-0000-4000-8000-000000000003','Window product C','physical','each','fixed','54350000-0000-4000-8000-000000000003',1000)$$,'shop C: product is created');
select is(public.inventory_opening_balance(pg_temp.ar_env(131,'54310000-0000-4000-8000-000000000003','54330000-0000-4000-8000-000000000003','54320000-0000-4000-8000-000000000031','54300000-0000-4000-8000-000000000003','inventory.opening_balance',
  jsonb_build_object('openingId','54363000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','54373000-0000-4000-8000-000000000001','productId','54340000-0000-4000-8000-000000000003','quantityThousandths','3000')))))->>'code','opening_recorded','shop C: opening stock');
select is(public.inventory_costing_declaration_save_v1(pg_temp.ar_env(132,'54310000-0000-4000-8000-000000000003','54330000-0000-4000-8000-000000000003','54320000-0000-4000-8000-000000000031','54300000-0000-4000-8000-000000000003','inventory.costing.declaration_save',
  jsonb_build_object('productId','54340000-0000-4000-8000-000000000003','expectedQuantityThousandths','3000','basis','known','valueMinor','600',
    'evidence','Verified opening receipt record','expectedRevisionId',null)))->>'code','declaration_saved','shop C: declaration saved');
select is(public.inventory_costing_checkpoint_attest(pg_temp.ar_env(133,'54310000-0000-4000-8000-000000000003','54330000-0000-4000-8000-000000000003','54320000-0000-4000-8000-000000000031','54300000-0000-4000-8000-000000000003','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Owner checked the known device')))->>'code','checkpoint_attested','shop C: device check attested');
reset role;
insert into private.inventory_costing_shop_release_authorizations(shop_id,contract_version,approval_reference,authorized_by,authorized_at,expires_at)
values ('54300000-0000-4000-8000-000000000003','luna.wac.bounded.v1','TEST-ONLY expired window','pgTAP 543',clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day');
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000003');
select is(public.inventory_costing_activate(pg_temp.ar_env(134,'54310000-0000-4000-8000-000000000003','54330000-0000-4000-8000-000000000003','54320000-0000-4000-8000-000000000031','54300000-0000-4000-8000-000000000003','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object(
    'productId','54340000-0000-4000-8000-000000000003','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record')))))->>'code',
  'costing_activated','shop C (only an EXPIRED direct authorization): activation succeeds');
reset role;
select is((select a.approval_reference from private.inventory_costing_shop_release_consumptions c
  join private.inventory_costing_shop_release_authorizations a using(authorization_id) where a.shop_id='54300000-0000-4000-8000-000000000003'),
  'automatic:global-release:luna.wac.bounded.v1',
  'WINDOW NEGATIVE (expired): the out-of-window direct row was ignored and the activation consumed its own automatic row');
select is((select count(*)::integer from private.inventory_costing_shop_release_consumptions c
  join private.inventory_costing_shop_release_authorizations a using(authorization_id) where a.shop_id='54300000-0000-4000-8000-000000000003' and a.approval_reference='TEST-ONLY expired window'),0,
  'WINDOW NEGATIVE (expired): the out-of-window row stays unconsumed');
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54310000-0000-4000-8000-000000000004','authenticated','authenticated','ar-owner-d@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('54300000-0000-4000-8000-000000000004','Time window shop D');
insert into public.shop_memberships(shop_id,user_id,role) values ('54300000-0000-4000-8000-000000000004','54310000-0000-4000-8000-000000000004','owner');
insert into public.devices(shop_id,id,first_seen_by) values ('54300000-0000-4000-8000-000000000004','54330000-0000-4000-8000-000000000004','54310000-0000-4000-8000-000000000004');
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000004');
select lives_ok($$select public.open_shop_session('54320000-0000-4000-8000-000000000004','54300000-0000-4000-8000-000000000004')$$,'shop D: prior session opens');
select lives_ok($$select public.activate_shop_session('54320000-0000-4000-8000-000000000004')$$,'shop D: prior session activates');
select lives_ok($$select public.begin_shop_closing('54320000-0000-4000-8000-000000000004')$$,'shop D: prior session begins closing');
select lives_ok($$select public.close_shop_session('54320000-0000-4000-8000-000000000004')$$,'shop D: prior session closes');
select lives_ok($$select public.open_shop_session('54320000-0000-4000-8000-000000000041','54300000-0000-4000-8000-000000000004')$$,'shop D: fresh session opens');
select lives_ok($$select public.activate_shop_session('54320000-0000-4000-8000-000000000041')$$,'shop D: fresh session activates');
select lives_ok($$select public.create_product('54340000-0000-4000-8000-000000000004','54300000-0000-4000-8000-000000000004','Window product D','physical','each','fixed','54350000-0000-4000-8000-000000000004',1000)$$,'shop D: product is created');
select is(public.inventory_opening_balance(pg_temp.ar_env(141,'54310000-0000-4000-8000-000000000004','54330000-0000-4000-8000-000000000004','54320000-0000-4000-8000-000000000041','54300000-0000-4000-8000-000000000004','inventory.opening_balance',
  jsonb_build_object('openingId','54364000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','54374000-0000-4000-8000-000000000001','productId','54340000-0000-4000-8000-000000000004','quantityThousandths','3000')))))->>'code','opening_recorded','shop D: opening stock');
select is(public.inventory_costing_declaration_save_v1(pg_temp.ar_env(142,'54310000-0000-4000-8000-000000000004','54330000-0000-4000-8000-000000000004','54320000-0000-4000-8000-000000000041','54300000-0000-4000-8000-000000000004','inventory.costing.declaration_save',
  jsonb_build_object('productId','54340000-0000-4000-8000-000000000004','expectedQuantityThousandths','3000','basis','known','valueMinor','600',
    'evidence','Verified opening receipt record','expectedRevisionId',null)))->>'code','declaration_saved','shop D: declaration saved');
select is(public.inventory_costing_checkpoint_attest(pg_temp.ar_env(143,'54310000-0000-4000-8000-000000000004','54330000-0000-4000-8000-000000000004','54320000-0000-4000-8000-000000000041','54300000-0000-4000-8000-000000000004','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Owner checked the known device')))->>'code','checkpoint_attested','shop D: device check attested');
reset role;
insert into private.inventory_costing_shop_release_authorizations(shop_id,contract_version,approval_reference,authorized_by,authorized_at,expires_at)
values ('54300000-0000-4000-8000-000000000004','luna.wac.bounded.v1','TEST-ONLY future window','pgTAP 543',clock_timestamp()+interval '1 day',clock_timestamp()+interval '7 days');
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000004');
select is(public.inventory_costing_activate(pg_temp.ar_env(144,'54310000-0000-4000-8000-000000000004','54330000-0000-4000-8000-000000000004','54320000-0000-4000-8000-000000000041','54300000-0000-4000-8000-000000000004','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object(
    'productId','54340000-0000-4000-8000-000000000004','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record')))))->>'code',
  'costing_activated','shop D (only a FUTURE-DATED direct authorization): activation succeeds');
reset role;
select is((select a.approval_reference from private.inventory_costing_shop_release_consumptions c
  join private.inventory_costing_shop_release_authorizations a using(authorization_id) where a.shop_id='54300000-0000-4000-8000-000000000004'),
  'automatic:global-release:luna.wac.bounded.v1',
  'WINDOW NEGATIVE (future): the out-of-window direct row was ignored and the activation consumed its own automatic row');
select is((select count(*)::integer from private.inventory_costing_shop_release_consumptions c
  join private.inventory_costing_shop_release_authorizations a using(authorization_id) where a.shop_id='54300000-0000-4000-8000-000000000004' and a.approval_reference='TEST-ONLY future window'),0,
  'WINDOW NEGATIVE (future): the out-of-window row stays unconsumed');
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('54310000-0000-4000-8000-000000000005','authenticated','authenticated','ar-owner-e@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('54300000-0000-4000-8000-000000000005','Time window shop E');
insert into public.shop_memberships(shop_id,user_id,role) values ('54300000-0000-4000-8000-000000000005','54310000-0000-4000-8000-000000000005','owner');
insert into public.devices(shop_id,id,first_seen_by) values ('54300000-0000-4000-8000-000000000005','54330000-0000-4000-8000-000000000005','54310000-0000-4000-8000-000000000005');
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000005');
select lives_ok($$select public.open_shop_session('54320000-0000-4000-8000-000000000005','54300000-0000-4000-8000-000000000005')$$,'shop E: prior session opens');
select lives_ok($$select public.activate_shop_session('54320000-0000-4000-8000-000000000005')$$,'shop E: prior session activates');
select lives_ok($$select public.begin_shop_closing('54320000-0000-4000-8000-000000000005')$$,'shop E: prior session begins closing');
select lives_ok($$select public.close_shop_session('54320000-0000-4000-8000-000000000005')$$,'shop E: prior session closes');
select lives_ok($$select public.open_shop_session('54320000-0000-4000-8000-000000000051','54300000-0000-4000-8000-000000000005')$$,'shop E: fresh session opens');
select lives_ok($$select public.activate_shop_session('54320000-0000-4000-8000-000000000051')$$,'shop E: fresh session activates');
select lives_ok($$select public.create_product('54340000-0000-4000-8000-000000000005','54300000-0000-4000-8000-000000000005','Window product E','physical','each','fixed','54350000-0000-4000-8000-000000000005',1000)$$,'shop E: product is created');
select is(public.inventory_opening_balance(pg_temp.ar_env(151,'54310000-0000-4000-8000-000000000005','54330000-0000-4000-8000-000000000005','54320000-0000-4000-8000-000000000051','54300000-0000-4000-8000-000000000005','inventory.opening_balance',
  jsonb_build_object('openingId','54365000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','54375000-0000-4000-8000-000000000001','productId','54340000-0000-4000-8000-000000000005','quantityThousandths','3000')))))->>'code','opening_recorded','shop E: opening stock');
select is(public.inventory_costing_declaration_save_v1(pg_temp.ar_env(152,'54310000-0000-4000-8000-000000000005','54330000-0000-4000-8000-000000000005','54320000-0000-4000-8000-000000000051','54300000-0000-4000-8000-000000000005','inventory.costing.declaration_save',
  jsonb_build_object('productId','54340000-0000-4000-8000-000000000005','expectedQuantityThousandths','3000','basis','known','valueMinor','600',
    'evidence','Verified opening receipt record','expectedRevisionId',null)))->>'code','declaration_saved','shop E: declaration saved');
select is(public.inventory_costing_checkpoint_attest(pg_temp.ar_env(153,'54310000-0000-4000-8000-000000000005','54330000-0000-4000-8000-000000000005','54320000-0000-4000-8000-000000000051','54300000-0000-4000-8000-000000000005','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Owner checked the known device')))->>'code','checkpoint_attested','shop E: device check attested');
reset role;
insert into private.inventory_costing_shop_release_authorizations(shop_id,contract_version,approval_reference,authorized_by,authorized_at,expires_at)
values ('54300000-0000-4000-8000-000000000005','luna.wac.bounded.v1','TEST-ONLY valid window','pgTAP 543',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 day');
set local role authenticated;
select pg_temp.ar_act('54310000-0000-4000-8000-000000000005');
select is(public.inventory_costing_activate(pg_temp.ar_env(154,'54310000-0000-4000-8000-000000000005','54330000-0000-4000-8000-000000000005','54320000-0000-4000-8000-000000000051','54300000-0000-4000-8000-000000000005','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object(
    'productId','54340000-0000-4000-8000-000000000005','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Verified opening receipt record')))))->>'code',
  'costing_activated','shop E (a VALID direct authorization): activation succeeds');
reset role;
select is((select a.approval_reference from private.inventory_costing_shop_release_consumptions c
  join private.inventory_costing_shop_release_authorizations a using(authorization_id) where a.shop_id='54300000-0000-4000-8000-000000000005'),'TEST-ONLY valid window',
  'WINDOW POSITIVE: a direct authorization with authorized_at <= now() < expires_at is the one consumed');
select is((select count(*)::integer from private.inventory_costing_shop_release_authorizations where shop_id='54300000-0000-4000-8000-000000000005'),1,
  'WINDOW POSITIVE: and no automatic row was minted beside it');

select * from finish();
rollback;
