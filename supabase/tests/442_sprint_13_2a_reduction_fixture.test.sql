begin;
select no_plan();
select throws_ok($$truncate private.credit_obligation_reductions$$,'23514',null,'reduction truncate is rejected');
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
select public.set_digital_sale_policy('44210000-0000-4000-8000-000000000001',true,'1000000',0);
select public.create_product('44260000-0000-4000-8000-000000000001','44210000-0000-4000-8000-000000000001','Original digital','digital_service','each','fixed','44270000-0000-4000-8000-000000000001',5000);
select public.create_product('44260000-0000-4000-8000-000000000002','44210000-0000-4000-8000-000000000001','Replacement digital','digital_service','each','fixed','44270000-0000-4000-8000-000000000002',5000);
select public.create_product('44260000-0000-4000-8000-000000000003','44210000-0000-4000-8000-000000000001','Second original digital','digital_service','each','fixed','44270000-0000-4000-8000-000000000003',5000);
select public.create_product('44260000-0000-4000-8000-000000000004','44210000-0000-4000-8000-000000000001','Second replacement digital','digital_service','each','fixed','44270000-0000-4000-8000-000000000004',5000);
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
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"44200000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is(public.owner_financial_position_v1('44210000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='44250000-0000-4000-8000-000000000001'))
  ->'customerReceivables'->>'outstandingCents','10000',
  'initial canonical credit sale is a 10,000-cent Owner receivable');
select is(public.owner_financial_position_v1('44210000-0000-4000-8000-000000000001',
  (select business_date-1 from public.shop_sessions where id='44250000-0000-4000-8000-000000000001'))
  ->'customerReceivables'->>'outstandingCents','0',
  'credit obligation effective on the session date is excluded before that date');
select is((select count(*)::int from private.credit_obligation_reductions where shop_id='44210000-0000-4000-8000-000000000001'),0,'correction workflow has no fixture-shop production reduction before the explicit rollback-only reduction');
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000001',true);
select is(public.correct_sale(pg_temp.env('44280000-0000-4000-8000-000000000002','sale.correct',2,
 jsonb_build_object('saleId','44290000-0000-4000-8000-000000000001','expectedRevision',0,
 'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','442b0000-0000-4000-8000-000000000001',
 'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','44260000-0000-4000-8000-000000000002',
 'quantityThousandths','1000','pricingMode','fixed','priceId','44270000-0000-4000-8000-000000000002'))),
 'effectiveTenderCents',jsonb_build_object('cash','0','card','0','credit','10000'),'stockEffectAck','none')))->>'code','sale_corrected','real correction supplies amendment provenance');
select is((select count(*)::int from public.sale_amendments where sale_id='44290000-0000-4000-8000-000000000001' and amendment_kind='correction'),1,'transitional correction parent is canonical');
select set_config('avyl.credit_reduction_write',
 '44210000-0000-4000-8000-000000000001:'||(select a.id::text||':'||a.operation_id::text from public.sale_amendments a where a.sale_id='44290000-0000-4000-8000-000000000001' and a.seq=1)||':'||pg_current_xact_id()::text,true);
insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at)
select '442d0000-0000-4000-8000-000000000001','44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001',
 o.id,o.sale_id,a.id,1500,'2000-01-01T00:00:00Z' from public.credit_obligations o
 join public.sale_amendments a on a.shop_id=o.shop_id and a.sale_id=o.sale_id and a.seq=1
 where o.sale_id='44290000-0000-4000-8000-000000000001';
set constraints public.credit_settlement_conservation_guard, private.credit_settlement_conservation_guard immediate;
select is((select reduced_cents::text||':'||remaining_cents::text||':'||ledger_valid::text from private.credit_obligation_ledger('44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001')),'1500:8500:true','ledger includes trusted rollback-only reduction');
select is(public.owner_financial_position_v1('44210000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='44250000-0000-4000-8000-000000000001'))
  ->'customerReceivables'->>'classification','CONFIRMED',
  'line correction with unchanged credit tender preserves a reconstructable receivable');
select is(public.owner_financial_position_v1('44210000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='44250000-0000-4000-8000-000000000001'))
  ->'customerReceivables'->>'outstandingCents',
  (select (o.original_cents::numeric
    -coalesce((select sum(a.amount_cents::numeric) from public.credit_repayment_allocations a
       where a.shop_id=o.shop_id and a.obligation_id=o.id),0)
    -coalesce((select sum(r.amount_cents::numeric) from private.credit_obligation_reductions r
       where r.shop_id=o.shop_id and r.obligation_id=o.id),0))::text
    from public.credit_obligations o where o.sale_id='44290000-0000-4000-8000-000000000001'),
  'reader agrees with independent original less repayment allocations and reduction source oracle');
select is(public.owner_financial_position_v1('44210000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='44250000-0000-4000-8000-000000000001'))
  ->'customerReceivables'->>'outstandingCents','8500',
  'the supported 1,500-cent obligation reduction is applied exactly once');
select ok((select recorded_at > '2026-01-01'::timestamptz from private.credit_obligation_reductions where id='442d0000-0000-4000-8000-000000000001'),'caller-supplied past recorded_at is overwritten after lock');
select is((select d.event_at from private.credit_decrement_events('44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001') d where d.event_kind='reduction' and d.tiebreak_id='reduction:442d0000-0000-4000-8000-000000000001'),(select x.recorded_at from private.credit_obligation_reductions x where x.id='442d0000-0000-4000-8000-000000000001'),'decrement event time is reduction time');
select is((select d.event_session_id from private.credit_decrement_events('44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001') d where d.event_kind='reduction' and d.tiebreak_id='reduction:442d0000-0000-4000-8000-000000000001'),(select a.event_session_id from public.sale_amendments a where a.sale_id='44290000-0000-4000-8000-000000000001' and a.seq=1),'decrement reporting session is amendment event session');
insert into public.shops(id,name) values('44210000-0000-4000-8000-000000000002','Cross-shop provenance probe');
select set_config('avyl.credit_reduction_write','44210000-0000-4000-8000-000000000001:'||
 (select a.id::text||':'||a.operation_id::text from public.sale_amendments a where a.sale_id='44290000-0000-4000-8000-000000000001' and a.seq=1)||':'||pg_current_xact_id()::text,true);
select throws_ok($$insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at)
 values('442d0000-0000-4000-8000-000000000101','44210000-0000-4000-8000-000000000002','44240000-0000-4000-8000-000000000001',
 (select id from public.credit_obligations where sale_id='44290000-0000-4000-8000-000000000001'),'44290000-0000-4000-8000-000000000001',
 (select id from public.sale_amendments where sale_id='44290000-0000-4000-8000-000000000001' and seq=1),1,clock_timestamp())$$,
 '42501','credit reduction requires trusted amendment provenance','cross-shop obligation binding is rejected');
select throws_ok($$insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at)
 values('442d0000-0000-4000-8000-000000000102','44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001',
 (select id from public.credit_obligations where sale_id='44290000-0000-4000-8000-000000000001'),'44290000-0000-4000-8000-000000000001',null,1,clock_timestamp())$$,
 '42501','credit reduction requires trusted amendment provenance','NULL amendment provenance is rejected and the column remains structurally NOT NULL');
select throws_ok($$insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at)
 values('442d0000-0000-4000-8000-000000000103','44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000002',
 (select id from public.credit_obligations where sale_id='44290000-0000-4000-8000-000000000001'),'44290000-0000-4000-8000-000000000001',
 (select id from public.sale_amendments where sale_id='44290000-0000-4000-8000-000000000001' and seq=1),1,clock_timestamp())$$,
 '42501','credit reduction requires trusted amendment provenance','wrong customer binding is rejected');
select throws_ok($$insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at)
 values('442d0000-0000-4000-8000-000000000104','44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001',
 (select id from public.credit_obligations where sale_id='44290000-0000-4000-8000-000000000001'),'44290000-0000-4000-8000-000000000002',
 (select id from public.sale_amendments where sale_id='44290000-0000-4000-8000-000000000001' and seq=1),1,clock_timestamp())$$,
 '42501','credit reduction requires trusted amendment provenance','wrong sale binding is rejected');
select throws_ok($$update private.credit_obligation_reductions set amount_cents=1$$,'23514',null,'reduction update is rejected');
select throws_ok($$delete from private.credit_obligation_reductions$$,'23514',null,'reduction delete is rejected');
select set_config('avyl.credit_reduction_write','wrong',true);
select throws_ok($$insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at) select gen_random_uuid(),x.shop_id,x.customer_id,x.obligation_id,x.sale_id,x.sale_amendment_id,1,clock_timestamp() from private.credit_obligation_reductions x$$,'42501',null,'untrusted reduction insert is rejected');

select is(public.correct_sale(pg_temp.env('44280000-0000-4000-8000-000000000003','sale.correct',3,
 jsonb_build_object('saleId','44290000-0000-4000-8000-000000000001','expectedRevision',1,
 'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','442b0000-0000-4000-8000-000000000002',
 'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','44260000-0000-4000-8000-000000000004',
 'quantityThousandths','1000','pricingMode','fixed','priceId','44270000-0000-4000-8000-000000000004'))),
 'effectiveTenderCents',jsonb_build_object('cash','0','card','0','credit','10000'),'stockEffectAck','none')))->>'code',
 'sale_corrected','second real amendment supplies a distinct reduction parent');
select set_config('avyl.credit_reduction_write',
 '44210000-0000-4000-8000-000000000001:'||(select a.id::text||':'||a.operation_id::text from public.sale_amendments a
 where a.sale_id='44290000-0000-4000-8000-000000000001' and a.seq=2)||':'||pg_current_xact_id()::text,true);
insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at)
select '442d0000-0000-4000-8000-000000000002',o.shop_id,o.customer_id,o.id,o.sale_id,a.id,500,'2000-01-01T00:00:00Z'
from public.credit_obligations o join public.sale_amendments a on a.shop_id=o.shop_id and a.sale_id=o.sale_id and a.seq=2
where o.sale_id='44290000-0000-4000-8000-000000000001';
select is((select count(*)::int from private.credit_obligation_reductions where shop_id='44210000-0000-4000-8000-000000000001'),2,'one obligation has two independent reduction rows');
select is((select reduced_cents::text||':'||remaining_cents::text from private.credit_obligation_ledger(
 '44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001') where ledger_seq=1),
 '2000:8000','two reductions sum without multiplication');

-- Rollback-only amendment child fixture. The production correction command
-- forbids credit tender changes; this exercises the existing guarded child
-- machinery and the sale-level effective-credit readers without adding a writer.
select set_config('avyl.sale_amendment_child_write',
 '44210000-0000-4000-8000-000000000001:'||(select a.id::text from public.sale_amendments a
 where a.sale_id='44290000-0000-4000-8000-000000000001' and a.seq=2),true);
insert into public.sale_amendment_tenders(id,shop_id,amendment_id,sale_id,tender_type,effect_type,amount_cents,direction,custody_state)
select '442e0000-0000-4000-8000-000000000011',a.shop_id,a.id,a.sale_id,'credit','reclass_out',1000,-1,'not_applicable'
from public.sale_amendments a where a.sale_id='44290000-0000-4000-8000-000000000001' and a.seq=2;
insert into public.sale_amendment_tenders(id,shop_id,amendment_id,sale_id,tender_type,effect_type,amount_cents,direction,custody_state)
select '442e0000-0000-4000-8000-000000000012',a.shop_id,a.id,a.sale_id,'card','reclass_in',1000,1,'not_applicable'
from public.sale_amendments a where a.sale_id='44290000-0000-4000-8000-000000000001' and a.seq=2;
select private.assert_amendment_event('44210000-0000-4000-8000-000000000001',
 (select a.id from public.sale_amendments a where a.sale_id='44290000-0000-4000-8000-000000000001' and a.seq=2));
select is((select credit_amount_cents from public.sale_tender_view where sale_id='44290000-0000-4000-8000-000000000001'),
 '9000','M9 sale tender credit reads effective amendment tender');
select is((select x->>'creditCents' from jsonb_array_elements(private.owner_recent_credit_sales('44210000-0000-4000-8000-000000000001')) x
 where x->>'saleId'='44290000-0000-4000-8000-000000000001'),
 '9000','M9 owner recent credit sale displays effective tender');
select is(public.owner_sales_summary('44210000-0000-4000-8000-000000000001','TODAY')->>'creditCents',
 '9000','M7 same-session activity includes amendment credit delta');

select public.create_product('44260000-0000-4000-8000-000000000005','44210000-0000-4000-8000-000000000001',
 'Independent B digital','digital_service','each','fixed','44270000-0000-4000-8000-000000000005',6000);
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000002',true);
create temporary table reserve_b as select public.reserve_credit_sale_operation('44210000-0000-4000-8000-000000000001',
 '44280000-0000-4000-8000-000000000004','sale.create',3) result;
select is(public.record_digital_sale(pg_temp.env((select (result->>'operationId')::uuid from reserve_b),'sale.create',2,
 jsonb_build_object('saleId','44290000-0000-4000-8000-000000000002','customerId','44240000-0000-4000-8000-000000000001',
 'payments',jsonb_build_array(jsonb_build_object('paymentId','442a0000-0000-4000-8000-000000000002','method','credit','amountCents','6000')),
 'lines',jsonb_build_array(jsonb_build_object('lineId','442b0000-0000-4000-8000-000000000003','productId','44260000-0000-4000-8000-000000000005',
 'pricingMode','fixed','quantityThousandths','1000','priceId','44270000-0000-4000-8000-000000000005','expectedLineTotalCents','6000'))),3))->>'code',
 'sale_recorded','independent B credit sale uses canonical headroom');
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000001',true);
select is(public.correct_sale(pg_temp.env('44280000-0000-4000-8000-000000000005','sale.correct',4,
 jsonb_build_object('saleId','44290000-0000-4000-8000-000000000002','expectedRevision',0,
 'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','442b0000-0000-4000-8000-000000000003',
 'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','44260000-0000-4000-8000-000000000005',
 'quantityThousandths','1000','pricingMode','fixed','priceId','44270000-0000-4000-8000-000000000005'))),
 'effectiveTenderCents',jsonb_build_object('cash','0','card','0','credit','6000'),'stockEffectAck','none')))->>'code',
 'sale_corrected','independent B amendment is canonical');
select set_config('avyl.credit_reduction_write',
 '44210000-0000-4000-8000-000000000001:'||(select a.id::text||':'||a.operation_id::text from public.sale_amendments a
 where a.sale_id='44290000-0000-4000-8000-000000000002' and a.seq=1)||':'||pg_current_xact_id()::text,true);
insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at)
select '442d0000-0000-4000-8000-000000000003',o.shop_id,o.customer_id,o.id,o.sale_id,a.id,300,'2000-01-01T00:00:00Z'
from public.credit_obligations o join public.sale_amendments a on a.shop_id=o.shop_id and a.sale_id=o.sale_id and a.seq=1
where o.sale_id='44290000-0000-4000-8000-000000000002';
select is((select count(*)::int from private.credit_obligation_reductions where shop_id='44210000-0000-4000-8000-000000000001'),3,'B owns an independent reduction row');
select is((select reduced_cents::text||':'||remaining_cents::text from private.credit_obligation_ledger(
 '44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001') where ledger_seq=2),
 '300:5700','B reduction does not affect A');

set constraints public.credit_settlement_conservation_guard, private.credit_settlement_conservation_guard deferred;
create function pg_temp.direct_card_allocation(target_op uuid,target_repay uuid,target_sale uuid,target_amount bigint,target_seq bigint)
returns void language plpgsql as $fixture$
declare shop uuid:='44210000-0000-4000-8000-000000000001'; customer uuid:='44240000-0000-4000-8000-000000000001';
begin
 perform set_config('avyl.operation_claim',shop::text||':'||target_op::text,true);
 insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
  actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
 values(shop,target_op,'credit.repayment.record',1,1,decode(repeat('00',32),'hex'),1,
  '44200000-0000-4000-8000-000000000001','owner','44230000-0000-4000-8000-000000000001',target_seq,
  '44250000-0000-4000-8000-000000000001','2026-10-18T10:00:00+02','Africa/Johannesburg','claimed');
 perform set_config('avyl.operation_execute',shop::text||':'||target_op::text,true);
 update public.operations set state='accepted',result_code='repayment_recorded',processed_at=clock_timestamp()
  where shop_id=shop and operation_id=target_op;
 perform set_config('avyl.repayment_write',shop::text||':'||target_op::text,true);
 insert into public.credit_repayments(id,shop_id,customer_id,operation_id,shop_session_id,actor_user_id,method,amount_cents,terminal_approved,recorded_at)
 values(target_repay,shop,customer,target_op,'44250000-0000-4000-8000-000000000001',
  '44200000-0000-4000-8000-000000000001','card',target_amount,true,'2026-10-18T10:00:00+02');
 perform set_config('avyl.repayment_allocation_write',shop::text||':'||target_repay::text,true);
 insert into public.credit_repayment_allocations(shop_id,repayment_id,customer_id,obligation_id,allocation_seq,amount_cents)
 select shop,target_repay,customer,o.id,1,target_amount from public.credit_obligations o
 where o.shop_id=shop and o.sale_id=target_sale;
end $fixture$;
select pg_temp.direct_card_allocation('44280000-0000-4000-8000-000000000101','442c0000-0000-4000-8000-000000000101',
 '44290000-0000-4000-8000-000000000001',2000,101);
select pg_temp.direct_card_allocation('44280000-0000-4000-8000-000000000102','442c0000-0000-4000-8000-000000000102',
 '44290000-0000-4000-8000-000000000001',1000,102);
select pg_temp.direct_card_allocation('44280000-0000-4000-8000-000000000103','442c0000-0000-4000-8000-000000000103',
 '44290000-0000-4000-8000-000000000002',700,103);
set constraints public.credit_settlement_conservation_guard, private.credit_settlement_conservation_guard immediate;
select is((select repaid_cents::text||':'||reduced_cents::text||':'||remaining_cents::text from private.credit_obligation_ledger(
 '44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001') where ledger_seq=1),
 '3000:2000:5000','M15 A has two allocations, two reductions, exact independently derived remaining');
select is((select repaid_cents::text||':'||reduced_cents::text||':'||remaining_cents::text from private.credit_obligation_ledger(
 '44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001') where ledger_seq=2),
 '700:300:5000','M15 B settlement is independent');
select is((select outstanding_cents::text||':'||open_obligation_count::text from private.customer_credit_state(
 '44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001','2026-10-18')),
 '10000:2','M15 customer aggregate counts each obligation once');
select is((select o.original_cents::numeric-sum(a.amount_cents::numeric)-sum(x.amount_cents::numeric)
 from public.credit_obligations o
 join public.credit_repayment_allocations a on a.shop_id=o.shop_id and a.obligation_id=o.id
 join private.credit_obligation_reductions x on x.shop_id=o.shop_id and x.obligation_id=o.id
 where o.sale_id='44290000-0000-4000-8000-000000000001' group by o.original_cents)::text,
 '0','M15 raw-join diagnostic shows child multiplication (the helper remains 5000)');

set constraints public.credit_settlement_conservation_guard, private.credit_settlement_conservation_guard deferred;
select is(public.record_credit_repayment(pg_temp.env('44280000-0000-4000-8000-000000000006','credit.repayment.record',5,
 jsonb_build_object('repaymentId','442c0000-0000-4000-8000-000000000006',
 'customerId','44240000-0000-4000-8000-000000000001','method','card','amountCents','100','terminalApproved',true)))->>'code',
 'repayment_recorded','production repayment writer accepts canonical post-reduction remaining');
select is((select o.ledger_seq::text||':'||a.amount_cents::text from public.credit_repayment_allocations a
 join public.credit_obligations o on o.shop_id=a.shop_id and o.id=a.obligation_id
 where a.repayment_id='442c0000-0000-4000-8000-000000000006'),
 '1:100','production repayment remains customer-wide FIFO after reductions');

-- M16 reduction-driven invalidity sweep.  The controlled guard mutation and
-- all fixture facts live below a savepoint; rollback restores the exact guard
-- and removes every row after the fail-closed consumers have been exercised.
savepoint m16_reduction_sweep;
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000002',true);
create temporary table m16_sale_reservation as
 select public.reserve_credit_sale_operation('44210000-0000-4000-8000-000000000001',
  '44280000-0000-4000-8000-000000000008','sale.create',3) result;
select is(public.record_digital_sale(pg_temp.env((select (result->>'operationId')::uuid from m16_sale_reservation),
 'sale.create',3,jsonb_build_object('saleId','44290000-0000-4000-8000-000000000003','customerId','44240000-0000-4000-8000-000000000001',
 'payments',jsonb_build_array(jsonb_build_object('paymentId','442a0000-0000-4000-8000-000000000003','method','credit','amountCents','5000')),
 'lines',jsonb_build_array(jsonb_build_object('lineId','442b0000-0000-4000-8000-000000000004','productId','44260000-0000-4000-8000-000000000001',
 'pricingMode','fixed','quantityThousandths','1000','priceId','44270000-0000-4000-8000-000000000001','expectedLineTotalCents','5000'))),3))->>'code',
 'sale_recorded','rollback-only M16 sale supplies canonical reduction provenance');
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000001',true);
select is(public.correct_sale(pg_temp.env('44280000-0000-4000-8000-000000000009','sale.correct',8,
 jsonb_build_object('saleId','44290000-0000-4000-8000-000000000003','expectedRevision',0,
 'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','442b0000-0000-4000-8000-000000000004',
 'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','44260000-0000-4000-8000-000000000001',
 'quantityThousandths','1000','pricingMode','fixed','priceId','44270000-0000-4000-8000-000000000001'))),
 'effectiveTenderCents',jsonb_build_object('cash','0','card','0','credit','5000'),'stockEffectAck','none')))->>'code',
 'sale_corrected','rollback-only M16 amendment supplies canonical provenance');
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000002',true);
create temporary table m16_sale_rejection_reservation as
 select public.reserve_credit_sale_operation('44210000-0000-4000-8000-000000000001',
  '44280000-0000-4000-8000-000000000010','sale.create',3) result;
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000001',true);
select is(encode(extensions.digest(pg_get_functiondef('private.guard_credit_obligation_reduction()'::regprocedure),'sha256'),'hex'),
 'c79dd9431a498610a21a3b24f071333abd5b9bfbf36b0c4c51a9c7ae7da3fe67',
 'M16 starts from the 13.2B phase-bound reduction guard fingerprint');
-- Narrow mutation: the mutant is derived from the production definition and only the
-- immediate headroom block is removed.  Lock, token, provenance, timestamp and kind checks
-- stay byte-for-byte production text.  The whole savepoint is rolled back below.
create function pg_temp.install_m16_headroom_mutant() returns text language plpgsql as $m16$
declare
  production text := pg_get_functiondef('private.guard_credit_obligation_reduction()'::regprocedure);
  block_start integer;
  block_end integer;
  removed text;
  mutant text;
begin
  block_start := position('  -- Enforce the reduction' in production);
  block_end := position('  return new;' in substring(production from block_start));
  if block_start = 0 or block_end = 0 then
    raise exception 'm16 headroom block not found';
  end if;
  block_end := block_start + block_end - 1;
  removed := substring(production from block_start for block_end - block_start);
  mutant := left(production, block_start - 1) || substring(production from block_end);
  if position('exceeds available obligation headroom' in removed) = 0
    or position('customer_credit_lock' in removed) > 0
    or position('exceeds available obligation headroom' in mutant) > 0
    or position('private.customer_credit_lock(new.shop_id,new.customer_id)' in mutant) = 0
    or position('avyl.credit_reduction_write' in mutant) = 0
    or position('credit reduction requires trusted amendment provenance' in mutant) = 0
    or position('new.recorded_at := clock_timestamp()' in mutant) = 0
    or position('amendment_kind not in' in mutant) = 0 then
    raise exception 'm16 mutant is not the headroom-only mutation';
  end if;
  execute mutant;
  return removed;
end $m16$;
select ok(position('exceeds available obligation headroom' in pg_temp.install_m16_headroom_mutant()) > 0,
 'M16 mutation removes exactly the immediate headroom block');
select ok(position('exceeds available obligation headroom' in pg_get_functiondef('private.guard_credit_obligation_reduction()'::regprocedure)) = 0,
 'installed M16 mutant has no immediate headroom predicate');
select ok(position('private.customer_credit_lock(new.shop_id,new.customer_id)' in pg_get_functiondef('private.guard_credit_obligation_reduction()'::regprocedure)) > 0,
 'installed M16 mutant keeps the customer lock');
select ok(position('avyl.credit_reduction_write' in pg_get_functiondef('private.guard_credit_obligation_reduction()'::regprocedure)) > 0,
 'installed M16 mutant keeps the trusted token check');
select ok(position('credit reduction requires trusted amendment provenance' in pg_get_functiondef('private.guard_credit_obligation_reduction()'::regprocedure)) > 0,
 'installed M16 mutant keeps provenance checks');
select ok(position('new.recorded_at := clock_timestamp()' in pg_get_functiondef('private.guard_credit_obligation_reduction()'::regprocedure)) > 0,
 'installed M16 mutant keeps the post-lock timestamp assignment');
set constraints public.credit_settlement_conservation_guard, private.credit_settlement_conservation_guard deferred;
select set_config('avyl.credit_reduction_write',
 '44210000-0000-4000-8000-000000000001:'||a.id::text||':'||a.operation_id::text||':'||pg_current_xact_id()::text,true)
from public.sale_amendments a where a.sale_id='44290000-0000-4000-8000-000000000003';
insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at)
select '442d0000-0000-4000-8000-000000000031',o.shop_id,o.customer_id,o.id,o.sale_id,a.id,5001,clock_timestamp()
from public.credit_obligations o join public.sale_amendments a on a.shop_id=o.shop_id and a.sale_id=o.sale_id
where o.sale_id='44290000-0000-4000-8000-000000000003';
select is((select remaining_cents::text||':'||ledger_valid::text from private.credit_obligation_ledger(
 '44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001')
 where sale_id='44290000-0000-4000-8000-000000000003'),'-1:false',
 'reduction-only over-settlement independently makes the canonical ledger invalid');
create function pg_temp.m16_fact_counts() returns jsonb language sql as $$
 select jsonb_build_object(
  'sales',(select count(*) from public.sales where shop_id='44210000-0000-4000-8000-000000000001'),
  'lines',(select count(*) from public.sale_lines where shop_id='44210000-0000-4000-8000-000000000001'),
  'payments',(select count(*) from public.sale_payments where shop_id='44210000-0000-4000-8000-000000000001'),
  'inventory',(select count(*) from public.inventory_movements where shop_id='44210000-0000-4000-8000-000000000001'),
  'cash',(select count(*) from public.cash_movements where shop_id='44210000-0000-4000-8000-000000000001'),
  'obligations',(select count(*) from public.credit_obligations where shop_id='44210000-0000-4000-8000-000000000001' and source='sale'),
  'repayments',(select count(*) from public.credit_repayments where shop_id='44210000-0000-4000-8000-000000000001'),
  'allocations',(select count(*) from public.credit_repayment_allocations where shop_id='44210000-0000-4000-8000-000000000001'),
  'reductions',(select count(*) from private.credit_obligation_reductions where shop_id='44210000-0000-4000-8000-000000000001'))
$$;
select pg_temp.m16_fact_counts() as before \gset m16_
select throws_ok($$select * from private.checked_credit_obligation_ledger('44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001')$$,
 'P0001','credit_obligation_ledger_invalid','checked canonical helper fails closed on reduction-only invalidity');
select throws_ok($$select * from private.read_credit_obligations('44210000-0000-4000-8000-000000000001')$$,
 'P0001','credit_obligation_ledger_invalid','obligation reader inherits canonical reduction validation');
select throws_ok($$select * from public.credit_obligation_view$$,
 'P0001','credit_obligation_ledger_invalid','public obligation view inherits canonical reduction validation');
select throws_ok($$select * from private.credit_position_current('44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001')$$,
 'P0001','credit_obligation_ledger_invalid','credit position fails closed on reduction-only invalidity');
select throws_ok($$select * from private.customer_credit_state('44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001','2026-10-18')$$,
 'P0001','credit_obligation_ledger_invalid','credit state fails closed on reduction-only invalidity');
select throws_ok($$select * from private.customer_credit_state_now('44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001')$$,
 'P0001','credit_obligation_ledger_invalid','current credit state fails closed on reduction-only invalidity');
select throws_ok($$select * from private.credit_delinquency_state('44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001','2026-10-18')$$,
 'P0001','credit_obligation_ledger_invalid','delinquency fails closed on reduction-only invalidity');
select throws_ok($$select * from private.credit_delinquency_state_now('44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001')$$,
 'P0001','credit_obligation_ledger_invalid','current delinquency fails closed on reduction-only invalidity');
select throws_ok($$select public.list_customer_credit_obligations('44210000-0000-4000-8000-000000000001','44240000-0000-4000-8000-000000000001')$$,
 'P0001','credit_obligation_ledger_invalid','customer obligation API fails closed on reduction-only invalidity');
select throws_ok($$select public.owner_credit_summary('44210000-0000-4000-8000-000000000001')$$,
 'P0001','credit_obligation_ledger_invalid','Owner credit summary inherits canonical validation');
select throws_ok($$select public.owner_attention_page('44210000-0000-4000-8000-000000000001')$$,
 'P0001','credit_obligation_ledger_invalid','Owner attention reader inherits canonical validation');
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000002',true);
select throws_ok($$select public.record_digital_sale(pg_temp.env((select (result->>'operationId')::uuid from m16_sale_rejection_reservation),
 'sale.create',4,jsonb_build_object('saleId','44290000-0000-4000-8000-000000000004','customerId','44240000-0000-4000-8000-000000000001',
 'payments',jsonb_build_array(jsonb_build_object('paymentId','442a0000-0000-4000-8000-000000000004','method','credit','amountCents','5000')),
 'lines',jsonb_build_array(jsonb_build_object('lineId','442b0000-0000-4000-8000-000000000005','productId','44260000-0000-4000-8000-000000000001',
 'pricingMode','fixed','quantityThousandths','1000','priceId','44270000-0000-4000-8000-000000000001','expectedLineTotalCents','5000'))),3))$$,
 'P0001','credit_obligation_ledger_invalid','create_sale eligibility inherits canonical reduction validation');
select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000001',true);
select throws_ok($$select public.record_credit_repayment(pg_temp.env('44280000-0000-4000-8000-000000000011','credit.repayment.record',900,
 jsonb_build_object('repaymentId','442c0000-0000-4000-8000-000000000031','customerId','44240000-0000-4000-8000-000000000001',
 'method','card','amountCents','100','terminalApproved',true)))$$,
 'P0001','credit_obligation_ledger_invalid','repayment writer inherits canonical reduction validation');
select is((select count(*)::integer from public.credit_repayments where id='442c0000-0000-4000-8000-000000000031'),0,
 'rejected repayment writer leaves no persisted repayment fact');
select is(pg_temp.m16_fact_counts(),:'m16_before'::jsonb,
 'rejected create_sale and repayment writer preserve all shop-wide business fact counts');
rollback to savepoint m16_reduction_sweep;
release savepoint m16_reduction_sweep;
select is(encode(extensions.digest(pg_get_functiondef('private.guard_credit_obligation_reduction()'::regprocedure),'sha256'),'hex'),
 'c79dd9431a498610a21a3b24f071333abd5b9bfbf36b0c4c51a9c7ae7da3fe67',
 'rollback restores the exact 13.2B phase-bound reduction guard definition');
select is((select (select count(*) from public.sales where id='44290000-0000-4000-8000-000000000003')::text||':'||
 (select count(*) from public.credit_obligations where sale_id='44290000-0000-4000-8000-000000000003')::text||':'||
 (select count(*) from private.credit_obligation_reductions where id='442d0000-0000-4000-8000-000000000031')::text),
 '0:0:0','M16 rollback removes its isolated sale, obligation, and invalid reduction fixture');

set constraints public.credit_settlement_conservation_guard, private.credit_settlement_conservation_guard immediate;
-- A later reporting session receives only its own amendment tender event.
select set_config('avyl.session_lifecycle','trusted',true);
update public.shop_sessions set state='closing' where id='44250000-0000-4000-8000-000000000001';
update public.shop_sessions set state='closed',closed_at=clock_timestamp(),
 closed_by='44200000-0000-4000-8000-000000000001'
where id='44250000-0000-4000-8000-000000000001';
with instant as (select clock_timestamp() as t)
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
select '44250000-0000-4000-8000-000000000002','44210000-0000-4000-8000-000000000001','open',
 t,'44200000-0000-4000-8000-000000000001',private.johannesburg_date(t) from instant;
select set_config('avyl.operation_claim','44210000-0000-4000-8000-000000000001:44280000-0000-4000-8000-000000000007',true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
 actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
values('44210000-0000-4000-8000-000000000001','44280000-0000-4000-8000-000000000007','sale.correct',1,1,
 decode(repeat('00',32),'hex'),1,'44200000-0000-4000-8000-000000000001','owner',
 '44230000-0000-4000-8000-000000000001',7,'44250000-0000-4000-8000-000000000002',
 '2026-10-18T10:00:00+02','Africa/Johannesburg','claimed');
select set_config('avyl.operation_execute','44210000-0000-4000-8000-000000000001:44280000-0000-4000-8000-000000000007',true);
update public.operations set state='accepted',result_code='sale_corrected',processed_at=clock_timestamp()
 where shop_id='44210000-0000-4000-8000-000000000001' and operation_id='44280000-0000-4000-8000-000000000007';
select set_config('avyl.sale_amendment_write',
 '44210000-0000-4000-8000-000000000001:44290000-0000-4000-8000-000000000001:44280000-0000-4000-8000-000000000007',true);
insert into public.sale_amendments(id,shop_id,sale_id,original_sale_operation_id,original_sale_session_id,
 original_sale_actor_user_id,operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,seq)
select '442e0000-0000-4000-8000-000000000021',s.shop_id,s.id,s.operation_id,s.shop_session_id,s.actor_user_id,
 '44280000-0000-4000-8000-000000000007','44250000-0000-4000-8000-000000000002',
 '44200000-0000-4000-8000-000000000001','owner','correction',3
from public.sales s where s.id='44290000-0000-4000-8000-000000000001';
select set_config('avyl.sale_amendment_child_write',
 '44210000-0000-4000-8000-000000000001:442e0000-0000-4000-8000-000000000021',true);
insert into public.sale_amendment_tenders(id,shop_id,amendment_id,sale_id,tender_type,effect_type,amount_cents,direction,custody_state)
values
('442e0000-0000-4000-8000-000000000022','44210000-0000-4000-8000-000000000001','442e0000-0000-4000-8000-000000000021','44290000-0000-4000-8000-000000000001','credit','reclass_out',500,-1,'not_applicable'),
('442e0000-0000-4000-8000-000000000023','44210000-0000-4000-8000-000000000001','442e0000-0000-4000-8000-000000000021','44290000-0000-4000-8000-000000000001','card','reclass_in',500,1,'not_applicable');
select private.assert_amendment_event('44210000-0000-4000-8000-000000000001','442e0000-0000-4000-8000-000000000021');
select is(public.owner_sales_summary('44210000-0000-4000-8000-000000000001','TODAY')->>'creditCents',
 '-500','M7 later session owns only its amendment credit delta');
select is((select credit_amount_cents from public.sale_tender_view where sale_id='44290000-0000-4000-8000-000000000001'),
 '8500','M9 sale-level credit accumulates amendments across reporting sessions');

-- Conservation boundaries. The deferred guard must reject a reduction-driven overrun (the
-- reduction plus the existing allocations exceed original while the allocations alone do not),
-- and a repayment whose allocations do not sum to its amount. Each probe defers the constraint
-- until its rows exist, so the immediate check fails on the complete impossible state.
create function pg_temp.reduction_overrun_probe() returns void language plpgsql as $probe$
begin
 set constraints public.credit_settlement_conservation_guard, private.credit_settlement_conservation_guard deferred;
 perform set_config('avyl.credit_reduction_write',
  '44210000-0000-4000-8000-000000000001:442e0000-0000-4000-8000-000000000021:44280000-0000-4000-8000-000000000007:'||pg_current_xact_id()::text,true);
 insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at)
 select '442d0000-0000-4000-8000-000000000011',o.shop_id,o.customer_id,o.id,o.sale_id,'442e0000-0000-4000-8000-000000000021',5000,clock_timestamp()
 from public.credit_obligations o
 where o.shop_id='44210000-0000-4000-8000-000000000001' and o.sale_id='44290000-0000-4000-8000-000000000001' and o.ledger_seq=1;
 set constraints public.credit_settlement_conservation_guard, private.credit_settlement_conservation_guard immediate;
end $probe$;
select throws_ok('select pg_temp.reduction_overrun_probe()','23514','credit reduction exceeds available obligation headroom','immediate reduction boundary rejects an overrun visible at INSERT time');

create function pg_temp.mismatched_card_repayment() returns void language plpgsql as $probe$
declare shop uuid:='44210000-0000-4000-8000-000000000001'; customer uuid:='44240000-0000-4000-8000-000000000001';
 target_op uuid:='44280000-0000-4000-8000-000000000201'; target_repay uuid:='442c0000-0000-4000-8000-000000000201';
begin
 set constraints public.credit_settlement_conservation_guard, private.credit_settlement_conservation_guard deferred;
 perform set_config('avyl.operation_claim',shop::text||':'||target_op::text,true);
 insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
  actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
 values(shop,target_op,'credit.repayment.record',1,1,decode(repeat('00',32),'hex'),1,
  '44200000-0000-4000-8000-000000000001','owner','44230000-0000-4000-8000-000000000001',201,
  '44250000-0000-4000-8000-000000000002','2026-10-18T10:00:00+02','Africa/Johannesburg','claimed');
 perform set_config('avyl.operation_execute',shop::text||':'||target_op::text,true);
 update public.operations set state='accepted',result_code='repayment_recorded',processed_at=clock_timestamp()
  where shop_id=shop and operation_id=target_op;
 perform set_config('avyl.repayment_write',shop::text||':'||target_op::text,true);
 insert into public.credit_repayments(id,shop_id,customer_id,operation_id,shop_session_id,actor_user_id,method,amount_cents,terminal_approved,recorded_at)
 values(target_repay,shop,customer,target_op,'44250000-0000-4000-8000-000000000002',
  '44200000-0000-4000-8000-000000000001','card',1000,true,clock_timestamp());
 perform set_config('avyl.repayment_allocation_write',shop::text||':'||target_repay::text,true);
 insert into public.credit_repayment_allocations(shop_id,repayment_id,customer_id,obligation_id,allocation_seq,amount_cents)
 select shop,target_repay,customer,o.id,1,900 from public.credit_obligations o
 where o.shop_id=shop and o.sale_id='44290000-0000-4000-8000-000000000001' and o.ledger_seq=1;
 set constraints public.credit_settlement_conservation_guard, private.credit_settlement_conservation_guard immediate;
end $probe$;
select throws_ok('select pg_temp.mismatched_card_repayment()','23514','credit settlement conservation violated','deferred guard rejects a repayment whose allocations do not sum to its amount');

create function pg_temp.allocation_last_overrun_probe() returns void language plpgsql as $probe$
declare shop uuid:='44210000-0000-4000-8000-000000000001';
 customer uuid:='44240000-0000-4000-8000-000000000001';
 target_op uuid:='44280000-0000-4000-8000-000000000202';
 target_repay uuid:='442c0000-0000-4000-8000-000000000202';
 amendment_id uuid; amendment_op uuid;
begin
 set constraints public.credit_settlement_conservation_guard, private.credit_settlement_conservation_guard deferred;
 select a.id,a.operation_id into amendment_id,amendment_op from public.sale_amendments a
 where a.sale_id='44290000-0000-4000-8000-000000000001' and a.seq=3;
 perform set_config('avyl.credit_reduction_write',shop::text||':'||amendment_id::text||':'||amendment_op::text||':'||pg_current_xact_id()::text,true);
 insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at)
 select '442d0000-0000-4000-8000-000000000012',o.shop_id,o.customer_id,o.id,o.sale_id,amendment_id,4900,clock_timestamp()
 from public.credit_obligations o where o.sale_id='44290000-0000-4000-8000-000000000001';
 perform set_config('avyl.operation_claim',shop::text||':'||target_op::text,true);
 insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
  actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
 values(shop,target_op,'credit.repayment.record',1,1,decode(repeat('00',32),'hex'),1,
  '44200000-0000-4000-8000-000000000001','owner','44230000-0000-4000-8000-000000000001',202,
  '44250000-0000-4000-8000-000000000002','2026-10-18T10:00:00+02','Africa/Johannesburg','claimed');
 perform set_config('avyl.operation_execute',shop::text||':'||target_op::text,true);
 update public.operations set state='accepted',result_code='repayment_recorded',processed_at=clock_timestamp()
 where shop_id=shop and operation_id=target_op;
 perform set_config('avyl.repayment_write',shop::text||':'||target_op::text,true);
 insert into public.credit_repayments(id,shop_id,customer_id,operation_id,shop_session_id,actor_user_id,method,amount_cents,terminal_approved,recorded_at)
 values(target_repay,shop,customer,target_op,'44250000-0000-4000-8000-000000000002',
  '44200000-0000-4000-8000-000000000001','card',1,true,clock_timestamp());
 perform set_config('avyl.repayment_allocation_write',shop::text||':'||target_repay::text,true);
 insert into public.credit_repayment_allocations(shop_id,repayment_id,customer_id,obligation_id,allocation_seq,amount_cents)
 select shop,target_repay,customer,o.id,1,1 from public.credit_obligations o
 where o.sale_id='44290000-0000-4000-8000-000000000001';
 set constraints public.credit_settlement_conservation_guard, private.credit_settlement_conservation_guard immediate;
end $probe$;
select throws_ok('select pg_temp.allocation_last_overrun_probe()','23514','credit settlement conservation violated',
 'allocation-last overrun inserts a valid reduction first and is rejected only by named deferred conservation');
select is((select count(*)::integer from public.credit_repayments where id='442c0000-0000-4000-8000-000000000202'),0,
 'rejected allocation-last transaction leaves no repayment header');
select is((select count(*)::integer from private.credit_obligation_reductions where id='442d0000-0000-4000-8000-000000000012'),0,
 'rejected allocation-last transaction leaves no reduction fact');

-- Immediate reduction boundary is isolated in a savepoint: successful probes
-- are deliberately rolled back, while over-bound probes must fail in the row guard.
create function pg_temp.reduction_boundary_probe(target_amount bigint,target_id uuid) returns void
language plpgsql as $probe$
declare amendment_id uuid; operation_id uuid;
begin
 select a.id,a.operation_id into amendment_id,operation_id from public.sale_amendments a
 where a.sale_id='44290000-0000-4000-8000-000000000001' and a.seq=3;
 perform set_config('avyl.credit_reduction_write','44210000-0000-4000-8000-000000000001:'||amendment_id::text||':'||operation_id::text||':'||pg_current_xact_id()::text,true);
 begin
  insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents,recorded_at)
  select target_id,o.shop_id,o.customer_id,o.id,o.sale_id,amendment_id,target_amount,'2000-01-01T00:00:00Z'
  from public.credit_obligations o where o.sale_id='44290000-0000-4000-8000-000000000001';
  raise exception using errcode='P0001',message='boundary_probe_rollback';
 exception when sqlstate 'P0001' then
  if sqlerrm<>'boundary_probe_rollback' then raise; end if;
 end;
end $probe$;
create function pg_temp.credit_fact_snapshot() returns jsonb language sql as $$
 select jsonb_build_object(
  'sales',(select count(*) from public.sales where shop_id='44210000-0000-4000-8000-000000000001'),
  'lines',(select count(*) from public.sale_lines where shop_id='44210000-0000-4000-8000-000000000001'),
  'payments',(select count(*) from public.sale_payments where shop_id='44210000-0000-4000-8000-000000000001'),
  'inventory',(select count(*) from public.inventory_movements where shop_id='44210000-0000-4000-8000-000000000001'),
  'cash',(select count(*) from public.cash_movements where shop_id='44210000-0000-4000-8000-000000000001'),
  'obligations',(select count(*) from public.credit_obligations where shop_id='44210000-0000-4000-8000-000000000001' and source='sale'),
  'reductions',(select count(*) from private.credit_obligation_reductions where shop_id='44210000-0000-4000-8000-000000000001'))
$$;
select pg_temp.credit_fact_snapshot() as fact_snapshot \gset boundary_
select lives_ok($$select pg_temp.reduction_boundary_probe(4900,'442d0000-0000-4000-8000-000000000021')$$,
 'exact remaining reduction amount is accepted by the immediate boundary');
select throws_ok($$select pg_temp.reduction_boundary_probe(4901,'442d0000-0000-4000-8000-000000000022')$$,
 '23514','credit reduction exceeds available obligation headroom','one cent above remaining is rejected immediately');
select is(pg_temp.credit_fact_snapshot(),:'boundary_fact_snapshot'::jsonb,
 'exact and rejected boundary probes leave all six business-fact categories and reduction rows unchanged');

select * from finish();
rollback;
