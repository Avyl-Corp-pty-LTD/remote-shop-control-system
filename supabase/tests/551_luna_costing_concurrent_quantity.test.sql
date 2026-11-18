begin;
select no_plan();

-- Concurrent quantity change during mid-session costing activation (review finding 3). The exact declared-versus-ledger
-- quantity equality is unchanged: a sale between the declaration and the activation makes the server refuse, activate
-- NOTHING and retry NOTHING; only the changed product needs a renewed declaration; the other product's declaration stays valid.

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('55110000-0000-4000-8000-000000000001','authenticated','authenticated','cq-owner@example.test','',now(),'{}','{}'),
 ('55110000-0000-4000-8000-000000000002','authenticated','authenticated','cq-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('55100000-0000-4000-8000-000000000001','Concurrent quantity shop');
insert into public.shop_memberships(shop_id,user_id,role) values ('55100000-0000-4000-8000-000000000001','55110000-0000-4000-8000-000000000001','owner'),('55100000-0000-4000-8000-000000000001','55110000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by) values ('55100000-0000-4000-8000-000000000001','55130000-0000-4000-8000-000000000001','55110000-0000-4000-8000-000000000001'),('55100000-0000-4000-8000-000000000001','55130000-0000-4000-8000-000000000002','55110000-0000-4000-8000-000000000002');
create function pg_temp.act(a uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',a::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',a,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.env(n integer, actor uuid, device uuid, op_type text, version integer, payload jsonb)
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',('551c0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'operationType',op_type,'payloadVersion',version,
    'shopId','55100000-0000-4000-8000-000000000001'::uuid,'actorId',actor,'deviceId',device,'localSequence',n,'shopSessionId','55120000-0000-4000-8000-000000000001'::uuid,'clientCreatedAt','2026-11-18T10:00:00+02:00','timezone','Africa/Johannesburg',
    'dependencyIds','[]'::jsonb,'payload',payload,'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='55100000-0000-4000-8000-000000000001' and m.user_id=actor));
$$;
set local role authenticated;
select pg_temp.act('55110000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('55120000-0000-4000-8000-000000000001','55100000-0000-4000-8000-000000000001')$$,'the session opens');
select lives_ok($$select public.activate_shop_session('55120000-0000-4000-8000-000000000001')$$,'and activates');
select lives_ok($$select public.create_product('55140000-0000-4000-8000-000000000001','55100000-0000-4000-8000-000000000001','Product one','physical','each','fixed','55150000-0000-4000-8000-000000000001',1000)$$,'product one');
select lives_ok($$select public.create_product('55140000-0000-4000-8000-000000000002','55100000-0000-4000-8000-000000000001','Product two','physical','each','fixed','55150000-0000-4000-8000-000000000002',1000)$$,'product two');
select is(public.inventory_opening_balance(pg_temp.env(10,'55110000-0000-4000-8000-000000000001','55130000-0000-4000-8000-000000000001','inventory.opening_balance',1,
  jsonb_build_object('openingId','55160000-0000-4000-8000-000000000001','lines',jsonb_build_array(
   jsonb_build_object('lineId','55170000-0000-4000-8000-000000000001','productId','55140000-0000-4000-8000-000000000001','quantityThousandths','3000'),
   jsonb_build_object('lineId','55170000-0000-4000-8000-000000000002','productId','55140000-0000-4000-8000-000000000002','quantityThousandths','2000')))))->>'code','opening_recorded','opening stock 3 and 2');
select is(public.inventory_costing_declaration_save_v1(pg_temp.env(41,'55110000-0000-4000-8000-000000000001','55130000-0000-4000-8000-000000000001','inventory.costing.declaration_save',1,
  jsonb_build_object('productId','55140000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Receipt book','expectedRevisionId',null)))->>'code','declaration_saved','P1 declared for 3');
select is(public.inventory_costing_declaration_save_v1(pg_temp.env(42,'55110000-0000-4000-8000-000000000001','55130000-0000-4000-8000-000000000001','inventory.costing.declaration_save',1,
  jsonb_build_object('productId','55140000-0000-4000-8000-000000000002','expectedQuantityThousandths','2000','basis','known','valueMinor','400','evidence','Receipt book','expectedRevisionId',null)))->>'code','declaration_saved','P2 declared for 2');
select is(public.inventory_costing_checkpoint_attest(pg_temp.env(43,'55110000-0000-4000-8000-000000000001','55130000-0000-4000-8000-000000000001','inventory.costing.checkpoint_attest',1,
  jsonb_build_object('knownDeviceCount',2,'evidence','Owner checked both devices')))->>'code','checkpoint_attested','the device check is attested');
reset role;
insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
  values('luna.wac.bounded.v1','TEST ONLY suite 551','pgTAP suite 551');

-- A Worker sells one of product one AFTER the Owner declared, BEFORE the Owner presses Activate ---------------------------
set local role authenticated;
select pg_temp.act('55110000-0000-4000-8000-000000000002');
select is(public.create_sale(pg_temp.env(20,'55110000-0000-4000-8000-000000000002','55130000-0000-4000-8000-000000000002','sale.create',2,jsonb_build_object(
    'saleId','551a0000-0000-4000-8000-000000000020',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','551b0000-0000-4000-8000-000000000020','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','551d0000-0000-4000-8000-000000000020','productId','55140000-0000-4000-8000-000000000001',
      'pricingMode','fixed','quantityThousandths','1000','priceId','55150000-0000-4000-8000-000000000001','expectedLineTotalCents','1000')))))->>'code','sale_recorded',
  'a Worker sells 1 of product one while the Owner is activating');
select pg_temp.act('55110000-0000-4000-8000-000000000001');
create temporary table first_try(result jsonb);
insert into first_try select public.inventory_costing_activate(pg_temp.env(44,'55110000-0000-4000-8000-000000000001','55130000-0000-4000-8000-000000000001','inventory.costing.activate',1,
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
    jsonb_build_object('productId','55140000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000','basis','known','valueMinor','600','evidence','Receipt book'),
    jsonb_build_object('productId','55140000-0000-4000-8000-000000000002','expectedQuantityThousandths','2000','basis','known','valueMinor','400','evidence','Receipt book')))));
select is((select result->>'state' from first_try),'rejected','EXACT EQUALITY KEPT: activation is refused when the ledger moved');
select ok((select result->>'code' from first_try) in ('declaration_quantity_mismatch','declaration_revision_stale'),'the refusal names the stock-changed code');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id='55100000-0000-4000-8000-000000000001'),0,'NOTHING was activated');
select is((select count(*)::integer from private.inventory_costing_shop_release_consumptions c join private.inventory_costing_shop_release_authorizations a using(authorization_id) where a.shop_id='55100000-0000-4000-8000-000000000001'),0,
  'and no authorization was consumed');
select is((select count(*)::integer from public.operations where shop_id='55100000-0000-4000-8000-000000000001' and operation_type='inventory.costing.activate'),1,'the server did not retry on its own: exactly one activation attempt exists');

-- Only the changed product needs a renewed declaration ------------------------------------------------------------------
select is((select trunc(r.declared_quantity_milli)::text from private.inventory_costing_declaration_revisions r where r.shop_id='55100000-0000-4000-8000-000000000001' and r.product_id='55140000-0000-4000-8000-000000000001' order by r.revision_number desc limit 1),'3000',
  'product one: its declaration still says 3 while the ledger now holds 2, so it is outdated by quantity');
select is((select (sum(m.quantity_delta)*1000)::integer from public.inventory_movements m where m.shop_id='55100000-0000-4000-8000-000000000001' and m.product_id='55140000-0000-4000-8000-000000000001'),2000,
  'the ledger quantity of product one is 2');
select ok(not (select r.stale from private.inventory_costing_declaration_revisions r where r.shop_id='55100000-0000-4000-8000-000000000001' and r.product_id='55140000-0000-4000-8000-000000000002' order by r.revision_number desc limit 1),
  'product two: its declaration was NOT disturbed and stays valid');
select is((select count(*)::integer from private.inventory_costing_declaration_revisions r where r.shop_id='55100000-0000-4000-8000-000000000001' and r.product_id='55140000-0000-4000-8000-000000000002'),1,'product two still has exactly its original revision');

set local role authenticated;
select pg_temp.act('55110000-0000-4000-8000-000000000001');
select is(public.inventory_costing_declaration_save_v1(pg_temp.env(45,'55110000-0000-4000-8000-000000000001','55130000-0000-4000-8000-000000000001','inventory.costing.declaration_save',1,
  jsonb_build_object('productId','55140000-0000-4000-8000-000000000001','expectedQuantityThousandths','2000','basis','known','valueMinor','400','evidence','Re-checked after the sale',
    'expectedRevisionId',(select r.revision_id from private.inventory_costing_declaration_revisions r where r.shop_id='55100000-0000-4000-8000-000000000001' and r.product_id='55140000-0000-4000-8000-000000000001' order by r.revision_number desc limit 1))))->>'code',
  'declaration_saved','the Owner renews only product one for the quantity now on hand');
select is(public.inventory_costing_activate(pg_temp.env(46,'55110000-0000-4000-8000-000000000001','55130000-0000-4000-8000-000000000001','inventory.costing.activate',1,
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
    jsonb_build_object('productId','55140000-0000-4000-8000-000000000001','expectedQuantityThousandths','2000','basis','known','valueMinor','400','evidence','Re-checked after the sale'),
    jsonb_build_object('productId','55140000-0000-4000-8000-000000000002','expectedQuantityThousandths','2000','basis','known','valueMinor','400','evidence','Receipt book')))))->>'code',
  'costing_activated','with the renewed declaration and the untouched one, the Owner'' second, explicit attempt activates');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id='55100000-0000-4000-8000-000000000001'),1,'exactly one activation');
select is((select count(*)::integer from private.inventory_costing_declaration_revisions r where r.shop_id='55100000-0000-4000-8000-000000000001' and r.product_id='55140000-0000-4000-8000-000000000002'),1,'product two was never re-declared');

select * from finish();
rollback;
