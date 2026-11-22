begin;
select no_plan();

create function pg_temp.act(target_actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',target_actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',target_actor,'role','authenticated','aud','authenticated')::text,true)
$$;
create function pg_temp.env(target_seq bigint,target_operation uuid,target_type text,target_payload jsonb,
  target_version integer default 1,target_actor uuid default '49800000-0000-4000-8000-000000000001',target_membership uuid default '49820000-0000-4000-8000-000000000001')
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',target_operation,'operationType',target_type,'payloadVersion',target_version,
    'shopId','49810000-0000-4000-8000-000000000001','actorId',target_actor,'actorMembershipId',target_membership,
    'deviceId',case when target_actor='49800000-0000-4000-8000-000000000002'::uuid then '49830000-0000-4000-8000-000000000002'::uuid else '49830000-0000-4000-8000-000000000001'::uuid end,
    'localSequence',target_seq,'shopSessionId','49840000-0000-4000-8000-000000000001',
    'clientCreatedAt','2026-11-03T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',target_payload)
$$;


insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('49800000-0000-4000-8000-000000000001','authenticated','authenticated','window-owner@example.test','',now(),'{}','{}'),
 ('49800000-0000-4000-8000-000000000002','authenticated','authenticated','window-worker@example.test','',now(),'{}','{}'),
 ('49800000-0000-4000-8000-000000000003','authenticated','authenticated','window-owner2@example.test','',now(),'{}','{}'),
 ('49800000-0000-4000-8000-000000000004','authenticated','authenticated','window-worker2@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('49810000-0000-4000-8000-000000000001','Return window shop'),('49810000-0000-4000-8000-000000000002','Other return window shop');
insert into public.shop_memberships(id,shop_id,user_id,role,revoked_at) values
 ('49820000-0000-4000-8000-000000000001','49810000-0000-4000-8000-000000000001','49800000-0000-4000-8000-000000000001','owner',null),
 ('49820000-0000-4000-8000-000000000002','49810000-0000-4000-8000-000000000001','49800000-0000-4000-8000-000000000002','worker',null),
 ('49820000-0000-4000-8000-000000000003','49810000-0000-4000-8000-000000000002','49800000-0000-4000-8000-000000000003','owner',null),
 ('49820000-0000-4000-8000-000000000004','49810000-0000-4000-8000-000000000002','49800000-0000-4000-8000-000000000004','worker',null);
insert into public.devices(shop_id,id,first_seen_by) values
 ('49810000-0000-4000-8000-000000000001','49830000-0000-4000-8000-000000000001','49800000-0000-4000-8000-000000000001'),
 ('49810000-0000-4000-8000-000000000001','49830000-0000-4000-8000-000000000002','49800000-0000-4000-8000-000000000002');

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('49840000-0000-4000-8000-000000000001','49810000-0000-4000-8000-000000000001')$$,'Owner opens the return-window session');
select lives_ok($$select public.record_opening_cash_float('49810000-0000-4000-8000-000000000001','49890000-0000-4000-8000-000000000002','49840000-0000-4000-8000-000000000001','100000')$$,'Owner anchors the cash basis');
select lives_ok($$select public.activate_shop_session('49840000-0000-4000-8000-000000000001')$$,'Owner activates the session');
select lives_ok($$select public.create_product('49870000-0000-4000-8000-000000000001','49810000-0000-4000-8000-000000000001','Window product','physical','each','fixed','49880000-0000-4000-8000-000000000001',1000)$$,'canonical product fixture');
select is(public.inventory_opening_balance(pg_temp.env(1,'49890000-0000-4000-8000-000000000001','inventory.opening_balance',
  jsonb_build_object('openingId','49500000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','49510000-0000-4000-8000-000000000001','productId','49870000-0000-4000-8000-000000000001','quantityThousandths','40000')))))->>'code',
  'opening_recorded','canonical stock opening for the fixture sales');
reset role;
alter table public.sales disable trigger sales_guard;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(2,'49860000-0000-4000-8000-000000000001','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000001','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000001','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000001','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale in3');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-3)::timestamp)+time '00:00:00') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000001';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(3,'49860000-0000-4000-8000-000000000002','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000002','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000002','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000002','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale in3_late');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-3)::timestamp)+time '23:59:59') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000002';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(4,'49860000-0000-4000-8000-000000000003','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000003','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000003','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000003','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale out3');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-4)::timestamp)+time '23:59:59') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000003';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(5,'49860000-0000-4000-8000-000000000004','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000004','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000004','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000004','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale in7');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-7)::timestamp)+time '00:00:00') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000004';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(6,'49860000-0000-4000-8000-000000000005','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000005','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000005','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000005','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale out7');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-8)::timestamp)+time '23:59:59') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000005';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(7,'49860000-0000-4000-8000-000000000006','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000006','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000006','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000006','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale in10');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-10)::timestamp)+time '00:00:00') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000006';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(8,'49860000-0000-4000-8000-000000000007','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000007','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000007','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000007','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale in10_late');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-10)::timestamp)+time '23:59:59') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000007';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(9,'49860000-0000-4000-8000-000000000008','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000008','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000008','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000008','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale out10');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-11)::timestamp)+time '23:59:59') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000008';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(10,'49860000-0000-4000-8000-000000000009','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000009','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000009','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000009','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale old_faulty');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-30)::timestamp)+time '12:00:00') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000009';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(11,'49860000-0000-4000-8000-000000000010','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000010','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000010','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000010','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale old_rights');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-30)::timestamp)+time '12:00:00') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000010';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(12,'49860000-0000-4000-8000-000000000011','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000011','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000011','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000011','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale old_wrong');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-30)::timestamp)+time '12:00:00') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000011';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(13,'49860000-0000-4000-8000-000000000012','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000012','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000012','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000012','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale old_change');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-30)::timestamp)+time '12:00:00') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000012';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(14,'49860000-0000-4000-8000-000000000013','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000013','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000013','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000013','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale old_owner_change');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-30)::timestamp)+time '12:00:00') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000013';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(15,'49860000-0000-4000-8000-000000000014','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000014','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000014','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000014','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale old_owner_faulty');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-30)::timestamp)+time '12:00:00') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000014';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(16,'49860000-0000-4000-8000-000000000015','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000015','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000015','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000015','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale today');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-0)::timestamp)+time '00:00:00') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000015';

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.env(17,'49860000-0000-4000-8000-000000000016','sale.create',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000016','payments',jsonb_build_array(jsonb_build_object('paymentId','49870000-0000-4000-8000-000000000016','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49880000-0000-4000-8000-000000000016','productId','49870000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','49880000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2))->>'code','sale_recorded','fixture sale legacy');
reset role;
update public.sales set recorded_at=(((((clock_timestamp() at time zone 'Africa/Johannesburg')::date-20)::timestamp)+time '12:00:00') at time zone 'Africa/Johannesburg') where id='49850000-0000-4000-8000-000000000016';


-- ---------------------------------------------------------------- setter authority and validation
set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.worker_refund_return_window_v1('49810000-0000-4000-8000-000000000001','49850000-0000-4000-8000-000000000001')->>'code','policy_not_configured',
  'reader reports an absent policy instead of inventing a window');

select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',0,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window 0 is rejected by the server');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',1,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window 1 is rejected by the server');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',2,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window 2 is rejected by the server');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',4,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window 4 is rejected by the server');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',5,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window 5 is rejected by the server');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',6,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window 6 is rejected by the server');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',8,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window 8 is rejected by the server');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',9,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window 9 is rejected by the server');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',11,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window 11 is rejected by the server');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',30,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window 30 is rejected by the server');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',3650,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window 3650 is rejected by the server');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',-1,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window -1 is rejected by the server');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',null,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','invalid_policy','window null is rejected by the server');
select is(public.owner_set_refund_policy_v2('49810000-0000-4000-8000-000000000001',30,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2,false)->>'code','invalid_policy','v2 setter also rejects a window outside 3, 7 or 10');
select is(public.owner_set_refund_policy_v2('49810000-0000-4000-8000-000000000001',null,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2,false)->>'code','invalid_policy','v2 setter rejects a missing window');
reset role;
select is((select count(*)::integer from private.shop_refund_policies where shop_id='49810000-0000-4000-8000-000000000001'),0,'rejected windows create no policy version');
set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',7,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','not_authorized','a Worker cannot configure the return window');
select pg_temp.act('49800000-0000-4000-8000-000000000003');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',7,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','not_authorized','an Owner of another shop cannot configure this shop''s return window');
select pg_temp.act('49800000-0000-4000-8000-000000000001');
reset role;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',3,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','refund_policy_saved','Owner saves the 3-day return window (first version)');
reset role;
select is((select return_window_days from private.shop_refund_policies where shop_id='49810000-0000-4000-8000-000000000001' order by version_number desc limit 1),3,'the authoritative policy version stores 3 days');

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.owner_set_refund_worker_authority_v1('49810000-0000-4000-8000-000000000001','49800000-0000-4000-8000-000000000002','10000','20000',true)->>'code','worker_refund_authority_saved','Owner delegates bounded cash refund authority');
reset role;

select is((select count(*)::integer from private.shop_refund_policy_audit where shop_id='49810000-0000-4000-8000-000000000001' and (policy_snapshot->>'return_window_days')::integer=3),1,'the audit snapshot records the saved window');
set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
create temporary table if not exists rw_capture(label text,result jsonb);
grant insert,select on rw_capture to authenticated;
insert into rw_capture select '3-day window: purchase on day -3 at 00:00:00 is inside',public.sale_refund_authorize(pg_temp.env(1,'49840000-0000-4000-8000-000000000001','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000001','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000001','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','customer_return'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'));
select is((select result->>'code' from rw_capture where label='3-day window: purchase on day -3 at 00:00:00 is inside'),'refund_authorized','3-day window: purchase on day -3 at 00:00:00 is inside');
reset role;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
create temporary table if not exists rw_capture(label text,result jsonb);
grant insert,select on rw_capture to authenticated;
insert into rw_capture select '3-day window: purchase on day -3 at 23:59:59 is inside',public.sale_refund_authorize(pg_temp.env(2,'49840000-0000-4000-8000-000000000002','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000002','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000002','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','customer_return'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'));
select is((select result->>'code' from rw_capture where label='3-day window: purchase on day -3 at 23:59:59 is inside'),'refund_authorized','3-day window: purchase on day -3 at 23:59:59 is inside');
reset role;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
create temporary table if not exists rw_capture(label text,result jsonb);
grant insert,select on rw_capture to authenticated;
insert into rw_capture select '3-day window: purchase on day -4 at 23:59:59 is outside and needs Owner approval',public.sale_refund_authorize(pg_temp.env(3,'49840000-0000-4000-8000-000000000003','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000003','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000003','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','customer_return'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'));
select is((select result->>'code' from rw_capture where label='3-day window: purchase on day -4 at 23:59:59 is outside and needs Owner approval'),'refund_approval_pending','3-day window: purchase on day -4 at 23:59:59 is outside and needs Owner approval');
reset role;

select is((select count(*)::integer from private.sale_refund_authorizations where sale_id='49850000-0000-4000-8000-000000000003'),0,'an outside-window ordinary return creates no authorization or cash leg');
select is((select escalation_code from private.sale_refund_approval_requests where sale_id='49850000-0000-4000-8000-000000000003'),'outside_voluntary_return_window','the request records the return-window reason');
select is((select policy_version from private.sale_refund_approval_requests where sale_id='49850000-0000-4000-8000-000000000003'),1,'the request is pinned to the policy version in force');
set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
select is(public.worker_refund_return_window_v1('49810000-0000-4000-8000-000000000001','49850000-0000-4000-8000-000000000001')->>'withinWindow','true','reader: inside the window');
select is(public.worker_refund_return_window_v1('49810000-0000-4000-8000-000000000001','49850000-0000-4000-8000-000000000003')->>'withinWindow','false','reader: outside the window');
select is((public.worker_refund_return_window_v1('49810000-0000-4000-8000-000000000001','49850000-0000-4000-8000-000000000003')->>'windowDays')::integer,3,'reader returns the configured window');
select is(public.worker_refund_return_window_v1('49810000-0000-4000-8000-000000000001','49850000-0000-4000-8000-000000000001')->>'lastVoluntaryDay',
  ((clock_timestamp() at time zone 'Africa/Johannesburg')::date)::text,'reader returns the last voluntary day');
select ok((public.worker_refund_return_window_v1('49810000-0000-4000-8000-000000000001','49850000-0000-4000-8000-000000000001')->'protectedReasons') ? 'faulty_product','reader lists the protected reasons');
select is(public.worker_refund_return_window_v1('49810000-0000-4000-8000-000000000001','49850000-0000-4000-8000-000000000015')->>'withinWindow','true','a sale from today is inside the window');
reset role;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
create temporary table if not exists rw_capture(label text,result jsonb);
grant insert,select on rw_capture to authenticated;
insert into rw_capture select 'statutory: faulty goods outside the voluntary window are not escalated',public.sale_refund_authorize(pg_temp.env(4,'49840000-0000-4000-8000-000000000004','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000009','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000009','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','faulty_product'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'));
select is((select result->>'code' from rw_capture where label='statutory: faulty goods outside the voluntary window are not escalated'),'refund_authorized','statutory: faulty goods outside the voluntary window are not escalated');
reset role;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
create temporary table if not exists rw_capture(label text,result jsonb);
grant insert,select on rw_capture to authenticated;
insert into rw_capture select 'statutory: a consumer-rights claim outside the window is not escalated',public.sale_refund_authorize(pg_temp.env(5,'49840000-0000-4000-8000-000000000005','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000010','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000010','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','consumer_rights'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'));
select is((select result->>'code' from rw_capture where label='statutory: a consumer-rights claim outside the window is not escalated'),'refund_authorized','statutory: a consumer-rights claim outside the window is not escalated');
reset role;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
create temporary table if not exists rw_capture(label text,result jsonb);
grant insert,select on rw_capture to authenticated;
insert into rw_capture select 'statutory: wrong item outside the window is not escalated',public.sale_refund_authorize(pg_temp.env(6,'49840000-0000-4000-8000-000000000006','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000011','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000011','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','wrong_item'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'));
select is((select result->>'code' from rw_capture where label='statutory: wrong item outside the window is not escalated'),'refund_authorized','statutory: wrong item outside the window is not escalated');
reset role;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
create temporary table if not exists rw_capture(label text,result jsonb);
grant insert,select on rw_capture to authenticated;
insert into rw_capture select 'discretionary change-of-mind outside the window is escalated',public.sale_refund_authorize(pg_temp.env(7,'49840000-0000-4000-8000-000000000007','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000012','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000012','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','customer_return'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'));
select is((select result->>'code' from rw_capture where label='discretionary change-of-mind outside the window is escalated'),'refund_approval_pending','discretionary change-of-mind outside the window is escalated');
reset role;

select is((select escalation_code from private.sale_refund_approval_requests where sale_id='49850000-0000-4000-8000-000000000012'),'outside_voluntary_return_window','change-of-mind outside the window is held for the Owner');
select is((select count(*)::integer from private.sale_refund_approval_requests where sale_id in ('49850000-0000-4000-8000-000000000009','49850000-0000-4000-8000-000000000010','49850000-0000-4000-8000-000000000011')),0,'protected reasons create no return-window approval request');

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',7,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','refund_policy_saved','Owner saves the 7-day return window (second version)');
reset role;
select is((select return_window_days from private.shop_refund_policies where shop_id='49810000-0000-4000-8000-000000000001' order by version_number desc limit 1),7,'the authoritative policy version stores 7 days');

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
create temporary table if not exists rw_capture(label text,result jsonb);
grant insert,select on rw_capture to authenticated;
insert into rw_capture select '7-day window: purchase on day -7 at 00:00:00 is inside',public.sale_refund_authorize(pg_temp.env(8,'49840000-0000-4000-8000-000000000008','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000004','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000004','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','customer_return'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'));
select is((select result->>'code' from rw_capture where label='7-day window: purchase on day -7 at 00:00:00 is inside'),'refund_authorized','7-day window: purchase on day -7 at 00:00:00 is inside');
reset role;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
create temporary table if not exists rw_capture(label text,result jsonb);
grant insert,select on rw_capture to authenticated;
insert into rw_capture select '7-day window: purchase on day -8 at 23:59:59 is outside',public.sale_refund_authorize(pg_temp.env(9,'49840000-0000-4000-8000-000000000009','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000005','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000005','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','customer_return'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'));
select is((select result->>'code' from rw_capture where label='7-day window: purchase on day -8 at 23:59:59 is outside'),'refund_approval_pending','7-day window: purchase on day -8 at 23:59:59 is outside');
reset role;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',10,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','refund_policy_saved','Owner saves the 10-day return window (third version)');
reset role;
select is((select return_window_days from private.shop_refund_policies where shop_id='49810000-0000-4000-8000-000000000001' order by version_number desc limit 1),10,'the authoritative policy version stores 10 days');

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
create temporary table if not exists rw_capture(label text,result jsonb);
grant insert,select on rw_capture to authenticated;
insert into rw_capture select '10-day window: purchase on day -10 at 00:00:00 is inside',public.sale_refund_authorize(pg_temp.env(10,'49840000-0000-4000-8000-000000000010','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000006','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000006','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','customer_return'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'));
select is((select result->>'code' from rw_capture where label='10-day window: purchase on day -10 at 00:00:00 is inside'),'refund_authorized','10-day window: purchase on day -10 at 00:00:00 is inside');
reset role;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
create temporary table if not exists rw_capture(label text,result jsonb);
grant insert,select on rw_capture to authenticated;
insert into rw_capture select '10-day window: purchase on day -10 at 23:59:59 is inside',public.sale_refund_authorize(pg_temp.env(11,'49840000-0000-4000-8000-000000000011','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000007','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000007','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','customer_return'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'));
select is((select result->>'code' from rw_capture where label='10-day window: purchase on day -10 at 23:59:59 is inside'),'refund_authorized','10-day window: purchase on day -10 at 23:59:59 is inside');
reset role;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
create temporary table if not exists rw_capture(label text,result jsonb);
grant insert,select on rw_capture to authenticated;
insert into rw_capture select '10-day window: purchase on day -11 at 23:59:59 is outside',public.sale_refund_authorize(pg_temp.env(12,'49840000-0000-4000-8000-000000000012','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000008','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000008','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','customer_return'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'));
select is((select result->>'code' from rw_capture where label='10-day window: purchase on day -11 at 23:59:59 is outside'),'refund_approval_pending','10-day window: purchase on day -11 at 23:59:59 is outside');
reset role;

-- The out3 request was created under the 3-day version and is now inside the (newer) 10-day window.
select is((select state from private.sale_refund_approval_requests where sale_id='49850000-0000-4000-8000-000000000003'),'pending','a pending request is not converted by a later policy change');
select is((select policy_version from private.sale_refund_approval_requests where sale_id='49850000-0000-4000-8000-000000000003'),1,'its policy snapshot stays at the version it was created under');

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
select is((public.sale_refund_authorize(pg_temp.env(13,'49840000-0000-4000-8000-000000000013','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000003','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000003','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','customer_return'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'))->>'code'),
  'refund_approval_pending','resubmitting a stale pending request does not create a duplicate or authorize cash');
reset role;
select is((select count(*)::integer from private.sale_refund_approval_requests where sale_id='49850000-0000-4000-8000-000000000003'),1,'resubmission reuses the single pending request');
select is((select count(*)::integer from private.sale_refund_authorizations where sale_id='49850000-0000-4000-8000-000000000003'),0,'still no authorization while the Owner has not decided');
select set_config('rw.request_id',(select id::text from private.sale_refund_approval_requests where sale_id='49850000-0000-4000-8000-000000000003'),true);
set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.owner_decide_refund_approval_v1('49810000-0000-4000-8000-000000000001',current_setting('rw.request_id')::uuid,'approved','goodwill exception')->>'code','refund_approval_granted','Owner approves the exception');
reset role;
select is((select count(*)::integer from private.sale_refund_authorizations where sale_id='49850000-0000-4000-8000-000000000003'),0,'approval alone authorizes no refund and no cash');

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
select is((public.sale_refund_authorize(pg_temp.env(14,'49840000-0000-4000-8000-000000000014','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000003','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000003','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','customer_return'),1,'49800000-0000-4000-8000-000000000002','49820000-0000-4000-8000-000000000002'))->>'code'),
  'refund_authorized','the approved request authorizes only through the final server checks');
reset role;
select is((select state from private.sale_refund_approval_requests where sale_id='49850000-0000-4000-8000-000000000003'),'used','the approved request is consumed once');

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',3,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','refund_policy_saved','Owner saves the 3-day return window (fourth version, for the Owner path)');
reset role;
select is((select return_window_days from private.shop_refund_policies where shop_id='49810000-0000-4000-8000-000000000001' order by version_number desc limit 1),3,'the authoritative policy version stores 3 days');

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
insert into rw_capture select 'owner path: change-of-mind outside the window',public.sale_refund_authorize(pg_temp.env(18,'49830000-0000-4000-8000-000000000018','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000013','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000013','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','customer_return'),1));
reset role;

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000001');
insert into rw_capture select 'owner path: faulty goods outside the window',public.sale_refund_authorize(pg_temp.env(19,'49830000-0000-4000-8000-000000000019','sale.refund.authorize',
  jsonb_build_object('saleId','49850000-0000-4000-8000-000000000014','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49880000-0000-4000-8000-000000000014','reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','faulty_product'),1));
reset role;

select isnt((select result->>'code' from rw_capture where label='owner path: change-of-mind outside the window'),'refund_authorized','Owner path: an ordinary return outside the window is not authorized without Owner approval handling');
select is((select result->>'code' from rw_capture where label='owner path: faulty goods outside the window'),'refund_authorized','Owner path: faulty goods outside the window are authorized');

set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000004');
select throws_ok($$select public.worker_refund_return_window_v1('49810000-0000-4000-8000-000000000001','49850000-0000-4000-8000-000000000001')$$,'42501','not_authorized','another shop''s Worker cannot read this shop''s sale or window');
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select throws_ok($$select public.worker_refund_return_window_v1('49810000-0000-4000-8000-000000000002','49850000-0000-4000-8000-000000000001')$$,'42501','not_authorized','an Owner cannot read another shop through its id');
select pg_temp.act('49800000-0000-4000-8000-000000000002');
select is(public.worker_refund_return_window_v1('49810000-0000-4000-8000-000000000001','49500000-0000-4000-8000-0000000000ff')->>'code','sale_not_found','an unknown sale id is just not found');
reset role;
select ok(not has_function_privilege('anon','public.worker_refund_return_window_v1(uuid,uuid)','EXECUTE') and has_function_privilege('authenticated','public.worker_refund_return_window_v1(uuid,uuid)','EXECUTE'),'reader is authenticated-only');

alter table private.shop_refund_policies drop constraint shop_refund_policy_return_window_options;
insert into private.shop_refund_policies(shop_id,version_number,effective_at,return_window_days,worker_per_refund_cents,worker_daily_cents,shop_daily_cents,
  allowed_reasons,allowed_conditions,require_return,allow_card_funded_cash,owner_approval_reasons,blocked_reasons,repeat_refund_threshold,created_by)
select shop_id,(select max(version_number)+1 from private.shop_refund_policies where shop_id='49810000-0000-4000-8000-000000000001'),clock_timestamp(),30,worker_per_refund_cents,worker_daily_cents,shop_daily_cents,
  allowed_reasons,allowed_conditions,require_return,allow_card_funded_cash,owner_approval_reasons,blocked_reasons,repeat_refund_threshold,created_by
from private.shop_refund_policies where shop_id='49810000-0000-4000-8000-000000000001' order by version_number desc limit 1;
alter table private.shop_refund_policies add constraint shop_refund_policy_return_window_options check(return_window_days in (3,7,10)) not valid;
create temporary table rw_legacy_row as select * from private.shop_refund_policies where shop_id='49810000-0000-4000-8000-000000000001' and return_window_days=30;
select is((select count(*)::integer from rw_legacy_row),1,'a pre-existing 30-day policy version can exist alongside the new constraint');
select ok((select not convalidated from pg_constraint where conname='shop_refund_policy_return_window_options'),'the constraint is NOT VALID so history is never rewritten');
set local role authenticated;
select pg_temp.act('49800000-0000-4000-8000-000000000002');
select is((public.worker_refund_return_window_v1('49810000-0000-4000-8000-000000000001','49850000-0000-4000-8000-000000000016')->>'windowDays')::integer,30,'a legacy window keeps being reported as it was saved');
select is(public.worker_refund_return_window_v1('49810000-0000-4000-8000-000000000001','49850000-0000-4000-8000-000000000016')->>'withinWindow','true','a legacy window keeps being enforced as it was saved');
select pg_temp.act('49800000-0000-4000-8000-000000000001');
select is(public.owner_set_refund_policy_v1('49810000-0000-4000-8000-000000000001',7,'10000','20000','50000',array['customer_return','faulty_product','wrong_item','consumer_rights'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,array[]::text[],array['fraud'],2)->>'code','refund_policy_saved','Owner can replace a legacy window by choosing 7 days');
reset role;
select is((select count(*)::integer from private.shop_refund_policies p join rw_legacy_row l using(shop_id,version_number) where p.return_window_days=30 and to_jsonb(p)=to_jsonb(l)),1,'the legacy version row is untouched after the new save');
select is((select return_window_days from private.shop_refund_policies where shop_id='49810000-0000-4000-8000-000000000001' order by version_number desc limit 1),7,'the new version carries the chosen window');
select lives_ok($$select private.assert_refund_consumer_registry()$$,'refund consumer registry remains valid');
select lives_ok($$select private.assert_sprint13_2a_capabilities()$$,'credit and financial capability manifests remain valid');
select lives_ok($$select private.assert_sprint13_2b_capabilities()$$,'refund lifecycle capability manifest remains valid');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'operation policy capability graph remains valid');
select * from finish();
rollback;
