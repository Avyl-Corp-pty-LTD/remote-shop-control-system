-- Local fixture provisioning for scripts/credit-reduction-concurrency.test.mjs. This file commits
-- on purpose: the rows must be visible to independent connections. They persist until the
-- canonical local reset (`pnpm supabase:reset`). The harness rebinds every fixture UUID per run.
begin;
select plan(6);
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
 values('44200000-0000-4000-8000-000000000001','authenticated','authenticated','credit-probe@example.test','',now(),'{}','{}'),
 ('44200000-0000-4000-8000-000000000002','authenticated','authenticated','credit-probe-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('44210000-0000-4000-8000-000000000001','Credit reduction probe');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('44220000-0000-4000-8000-000000000001','44210000-0000-4000-8000-000000000001','44200000-0000-4000-8000-000000000001','owner'),
 ('44220000-0000-4000-8000-000000000002','44210000-0000-4000-8000-000000000001','44200000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('44210000-0000-4000-8000-000000000001','44230000-0000-4000-8000-000000000001','44200000-0000-4000-8000-000000000001'),
 ('44210000-0000-4000-8000-000000000001','44230000-0000-4000-8000-000000000002','44200000-0000-4000-8000-000000000002');
select set_config('avyl.customer_write','trusted:44210000-0000-4000-8000-000000000001:44240000-0000-4000-8000-000000000001',true);
insert into public.customers(shop_id,id,created_by) values
 ('44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001','44200000-0000-4000-8000-000000000001');
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claim.role','authenticated',true);
select public.open_shop_session('44250000-0000-4000-8000-000000000001','44210000-0000-4000-8000-000000000001');
select public.record_opening_cash_float('44210000-0000-4000-8000-000000000001','442e0000-0000-4000-8000-000000000001','44250000-0000-4000-8000-000000000001','10000');
select public.activate_shop_session('44250000-0000-4000-8000-000000000001');
select public.set_credit_policy('44210000-0000-4000-8000-000000000001','442f0000-0000-4000-8000-000000000001','20000');
select public.create_product('44260000-0000-4000-8000-000000000001','44210000-0000-4000-8000-000000000001','Original digital','digital_service','each','fixed','44270000-0000-4000-8000-000000000001',5000);
select public.create_product('44260000-0000-4000-8000-000000000002','44210000-0000-4000-8000-000000000001','Replacement digital','digital_service','each','fixed','44270000-0000-4000-8000-000000000002',5000);
select public.create_product('44260000-0000-4000-8000-000000000003','44210000-0000-4000-8000-000000000001','Second original digital','digital_service','each','fixed','44270000-0000-4000-8000-000000000003',5000);
select public.create_product('44260000-0000-4000-8000-000000000004','44210000-0000-4000-8000-000000000001','Second replacement digital','digital_service','each','fixed','44270000-0000-4000-8000-000000000004',5000);
select public.set_digital_sale_policy('44210000-0000-4000-8000-000000000001',true,'9223372036854775807',0);
create function pg_temp.env(op uuid,kind text,seq bigint,payload jsonb,version integer default 1)
returns jsonb language sql as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',kind,'payloadVersion',version,
  'shopId','44210000-0000-4000-8000-000000000001','actorId',auth.uid(),
  'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='44210000-0000-4000-8000-000000000001' and m.user_id=auth.uid()),
  'deviceId',case when auth.uid()='44200000-0000-4000-8000-000000000002'::uuid then '44230000-0000-4000-8000-000000000002' else '44230000-0000-4000-8000-000000000001' end,
  'localSequence',seq,'shopSessionId','44250000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-18T10:00:00+02:00',
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000002',true);
create temporary table reserve_op as select public.reserve_credit_sale_operation('44210000-0000-4000-8000-000000000001','44280000-0000-4000-8000-000000000001','sale.create',3) result;
select is(public.record_digital_sale(pg_temp.env((select (result->>'operationId')::uuid from reserve_op),'sale.create',1,
 jsonb_build_object('saleId','44290000-0000-4000-8000-000000000001','customerId','44240000-0000-4000-8000-000000000001',
 'payments',jsonb_build_array(jsonb_build_object('paymentId','442a0000-0000-4000-8000-000000000001','method','credit','amountCents','10000')),
 'lines',jsonb_build_array(jsonb_build_object('lineId','442b0000-0000-4000-8000-000000000001','productId','44260000-0000-4000-8000-000000000001',
 'pricingMode','fixed','quantityThousandths','1000','priceId','44270000-0000-4000-8000-000000000001','expectedLineTotalCents','5000'),
 jsonb_build_object('lineId','442b0000-0000-4000-8000-000000000002','productId','44260000-0000-4000-8000-000000000003',
 'pricingMode','fixed','quantityThousandths','1000','priceId','44270000-0000-4000-8000-000000000003','expectedLineTotalCents','5000'))),3))->>'code','sale_recorded','canonical credit sale created');
select is((select count(*)::int from public.credit_obligations where sale_id='44290000-0000-4000-8000-000000000001'),1,'sale owns one obligation');
select is((select count(*)::int from private.credit_obligation_reductions),0,'correction workflow has no production reduction');
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000001',true);
select is(public.correct_sale(pg_temp.env('44280000-0000-4000-8000-000000000002','sale.correct',2,
 jsonb_build_object('saleId','44290000-0000-4000-8000-000000000001','expectedRevision',0,
 'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','442b0000-0000-4000-8000-000000000001',
 'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','44260000-0000-4000-8000-000000000002',
 'quantityThousandths','1000','pricingMode','fixed','priceId','44270000-0000-4000-8000-000000000002'))),
 'effectiveTenderCents',jsonb_build_object('cash','0','card','0','credit','10000'),'stockEffectAck','none')))->>'code','sale_corrected','real correction supplies amendment provenance');
select is((select count(*)::int from public.sale_amendments where sale_id='44290000-0000-4000-8000-000000000001' and amendment_kind='correction'),1,'transitional correction parent is canonical');
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000002',true);
create temporary table reserve_b as select public.reserve_credit_sale_operation('44210000-0000-4000-8000-000000000001','44280000-0000-4000-8000-000000000003','sale.create',3) result;
select is(public.record_digital_sale(pg_temp.env((select (result->>'operationId')::uuid from reserve_b),'sale.create',3,
 jsonb_build_object('saleId','44290000-0000-4000-8000-000000000002','customerId','44240000-0000-4000-8000-000000000001',
 'payments',jsonb_build_array(jsonb_build_object('paymentId','442a0000-0000-4000-8000-000000000002','method','credit','amountCents','5000')),
 'lines',jsonb_build_array(jsonb_build_object('lineId','442b0000-0000-4000-8000-000000000003','productId','44260000-0000-4000-8000-000000000001',
 'pricingMode','fixed','quantityThousandths','1000','priceId','44270000-0000-4000-8000-000000000001','expectedLineTotalCents','5000'))),3))->>'code','sale_recorded','independent second obligation supports direct allocation guard race');
select * from finish();
commit;
