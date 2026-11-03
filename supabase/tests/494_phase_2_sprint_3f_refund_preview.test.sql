begin;
select no_plan();

-- The canonical customer-registration RPC requires the two Vault keys used
-- by the privacy-preserving identity service. Keep these fixtures scoped to
-- this rollback-only pgTAP transaction, matching the approved Suite 461 setup.
do $identity_test_keys$
begin
  if not exists(select 1 from vault.secrets where name='identity_enc_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'identity_enc_v1','Sprint 3F rollback-only test key');
  end if;
  if not exists(select 1 from vault.secrets where name='identity_blind_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'identity_blind_v1','Sprint 3F rollback-only test key');
  end if;
end
$identity_test_keys$;

select ok(to_regprocedure('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)') is not null,
  'Owner refund preview has the approved v1 signature');
select ok((select p.prosecdef and p.provolatile='s' and p.proowner='postgres'::regrole
    and p.proconfig @> array['search_path=""']
    from pg_catalog.pg_proc p where p.oid='public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure),
  'preview is stable, SECURITY DEFINER, owned by postgres and fixes search_path');
select ok(has_function_privilege('authenticated','public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)','EXECUTE')
  and not has_function_privilege('anon','public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)','EXECUTE')
  and not has_function_privilege('service_role','public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)','EXECUTE'),
  'preview execute privilege is limited to authenticated sessions');
select ok(position('private.require_owner_dashboard(p_shop_id)' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0,
  'preview requires current same-shop Owner authority');
select ok(position('private.effective_sale_lines(p_shop_id,p_sale_id)' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0
  and position('private.effective_sale_tenders(p_shop_id,p_sale_id)' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0
  and position('private.checked_credit_obligation_ledger(p_shop_id,customer)' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0,
  'preview reads canonical effective lines, tenders and checked credit ledger');
select ok(position('floor(((line_row.all_reversed_quantity+source_quantity)*1000*line_row.unit_price_cents+500)/1000)' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0
  and position('-line_row.all_reversed_value' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0
  and position('floor(((prior_quantity+source_quantity)*1000*source_row.unit_price_cents+500)/1000)-prior_value' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0,
  'preview uses canonical integer-cent cumulative rounding for eligibility and plan values');
select ok(position('insert into private.sale_refund_authorizations' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))=0
  and position('insert into public.sale_amendments' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))=0
  and position('insert into public.operations' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))=0,
  'preview creates no financial or operation facts');
select ok(position('perform private.require_owner_dashboard(p_shop_id)' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0
  and position('sale_revision_conflict' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0
  and position('refund_authorization_open' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0
  and position('credit_reimbursement_invalid' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0,
  'preview enforces shop scope and returns canonical stale, reservation and credit denial codes');
select lives_ok($$select private.assert_refund_consumer_registry()$$,
  'refund reader registry recognizes the preview');
select lives_ok($$select private.assert_sprint13_2a_capabilities()$$,
  'credit and financial capability manifests remain valid');
select lives_ok($$select private.assert_sprint13_2b_capabilities()$$,
  'refund lifecycle capability manifest remains valid');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,
  'operation policy and closing capability graph remain valid');
select is((select classification from private.refund_consumer_registry
  where consumer_signature='public.owner_cash_summary_v2(uuid)'), 'financial_reader',
  'B-1: owner cash summary v2 is registered as a financial reader');
select ok(position('insert into' in lower(pg_get_functiondef('public.owner_cash_summary_v2(uuid)'::regprocedure)))=0
  and position('update ' in lower(pg_get_functiondef('public.owner_cash_summary_v2(uuid)'::regprocedure)))=0
  and position('delete ' in lower(pg_get_functiondef('public.owner_cash_summary_v2(uuid)'::regprocedure)))=0,
  'owner cash summary v2 contains no financial writes');
select ok(position('a.current_state in (''authorized'',''executing'',''executed'')' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0
  and position('a.current_state<>''authorized'' or a.expires_at>statement_timestamp()' in pg_get_functiondef('public.owner_sale_refund_preview_v1(uuid,uuid,jsonb)'::regprocedure))>0
  and position('a.current_state<>''authorized'' or a.expires_at>clock_timestamp()' in pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure))>0,
  'L-A: preview and writer count executing/executed reservations after nominal expiry but age out untouched authorized reservations');

-- Behavioral fixture: create a genuine, online cash sale through the canonical
-- sale and inventory RPCs, then call the preview and refund writers as Owner.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('49400000-0000-4000-8000-000000000001','authenticated','authenticated','refund-preview-owner@example.test','',now(),'{}','{}'),
 ('49400000-0000-4000-8000-000000000002','authenticated','authenticated','refund-preview-revoked@example.test','',now(),'{}','{}'),
 ('49400000-0000-4000-8000-000000000003','authenticated','authenticated','refund-preview-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('49410000-0000-4000-8000-000000000001','Refund preview shop'),
 ('49410000-0000-4000-8000-000000000002','Refund preview privacy shop');
insert into public.shop_memberships(id,shop_id,user_id,role,revoked_at) values
 ('49420000-0000-4000-8000-000000000001','49410000-0000-4000-8000-000000000001','49400000-0000-4000-8000-000000000001','owner',null),
 ('49420000-0000-4000-8000-000000000002','49410000-0000-4000-8000-000000000002','49400000-0000-4000-8000-000000000001','owner',null),
 ('49420000-0000-4000-8000-000000000003','49410000-0000-4000-8000-000000000001','49400000-0000-4000-8000-000000000002','owner',now()),
 ('49420000-0000-4000-8000-000000000004','49410000-0000-4000-8000-000000000001','49400000-0000-4000-8000-000000000003','worker',null);
insert into public.devices(shop_id,id,first_seen_by) values
 ('49410000-0000-4000-8000-000000000001','49430000-0000-4000-8000-000000000001','49400000-0000-4000-8000-000000000001'),
 ('49410000-0000-4000-8000-000000000001','49430000-0000-4000-8000-000000000002','49400000-0000-4000-8000-000000000003');
create function pg_temp.refund_preview_act(target_actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',target_actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',target_actor,'role','authenticated','aud','authenticated')::text,true)
$$;
-- Register the synthetic credit customer through the canonical Owner RPC so
-- the fixture establishes its trusted registration and operation provenance.
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select public.register_customer('49410000-0000-4000-8000-000000000001',
  '494a0000-0000-4000-8000-000000000001','Refund','Preview','0821234567','8001015009087',true);
reset role;
create function pg_temp.refund_preview_env(target_seq bigint,target_operation uuid,target_type text,target_payload jsonb,
  target_version integer default 1,target_actor uuid default '49400000-0000-4000-8000-000000000001',
  target_membership uuid default '49420000-0000-4000-8000-000000000001')
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',target_operation,'operationType',target_type,'payloadVersion',target_version,
    'shopId','49410000-0000-4000-8000-000000000001','actorId',target_actor,
    'actorMembershipId',target_membership,'deviceId',case when target_actor='49400000-0000-4000-8000-000000000003'::uuid
      then '49430000-0000-4000-8000-000000000002'::uuid else '49430000-0000-4000-8000-000000000001'::uuid end,
    'localSequence',target_seq,'shopSessionId','49440000-0000-4000-8000-000000000001',
    'clientCreatedAt','2026-11-03T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',target_payload)
$$;
create temp table refund_preview_auth_capture(result jsonb);
grant insert,select on refund_preview_auth_capture to authenticated;
create temp table refund_preview_attempt_capture(result jsonb);
grant insert,select on refund_preview_attempt_capture to authenticated;
create temp table refund_preview_fact_snapshot(facts jsonb);
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is(public.set_credit_policy('49410000-0000-4000-8000-000000000001','494b0000-0000-4000-8000-000000000001','10000')->>'code',
  'credit_policy_set','Owner configures a bounded credit policy for the credit fixture');
select public.set_customer_credit_access('49410000-0000-4000-8000-000000000001',
  '494a0000-0000-4000-8000-000000000001','494b0000-0000-4000-8000-000000000002',true,'5000',1);
select lives_ok($$select public.open_shop_session('49440000-0000-4000-8000-000000000001','49410000-0000-4000-8000-000000000001')$$,
  'Owner opens the refund preview session');
select lives_ok($$select public.record_opening_cash_float('49410000-0000-4000-8000-000000000001','49490000-0000-4000-8000-000000000002',
  '49440000-0000-4000-8000-000000000001','10000')$$,
  'Owner anchors the session cash basis before the refund operation');
select lives_ok($$select public.activate_shop_session('49440000-0000-4000-8000-000000000001')$$,
  'Owner activates the refund preview session');
select lives_ok($$select public.create_product('49470000-0000-4000-8000-000000000001','49410000-0000-4000-8000-000000000001',
  'Refund preview product','physical','each','fixed','49480000-0000-4000-8000-000000000001',2500)$$,
  'canonical product fixture provides exact 2500-cent unit price');
select is(public.inventory_opening_balance(pg_temp.refund_preview_env(1,'49490000-0000-4000-8000-000000000001','inventory.opening_balance',
  jsonb_build_object('openingId','49500000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','49510000-0000-4000-8000-000000000001','productId','49470000-0000-4000-8000-000000000001','quantityThousandths','2000')))))->>'code',
  'opening_recorded','canonical stock opening provides a valid physical sale source');
select is(public.create_sale(pg_temp.refund_preview_env(2,'49460000-0000-4000-8000-000000000001','sale.create',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000001',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','49520000-0000-4000-8000-000000000001','method','cash','amountCents','2500')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49530000-0000-4000-8000-000000000001',
      'productId','49470000-0000-4000-8000-000000000001','pricingMode','fixed','quantityThousandths','1000',
      'priceId','49480000-0000-4000-8000-000000000001','expectedLineTotalCents','2500'))),2))->>'code',
  'sale_recorded','fixture sale is created through canonical sale operation');
create temp table refund_preview_credit_reservation(result jsonb);
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000003');
insert into refund_preview_credit_reservation select public.reserve_credit_sale_operation(
  '49410000-0000-4000-8000-000000000001','494b0000-0000-4000-8000-000000000003','sale.create',3);
select is(public.create_sale(pg_temp.refund_preview_env(1,(select (result->>'operationId')::uuid from refund_preview_credit_reservation),'sale.create',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000002','customerId','494a0000-0000-4000-8000-000000000001',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','49520000-0000-4000-8000-000000000002','method','credit','amountCents','2500')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49530000-0000-4000-8000-000000000002',
      'productId','49470000-0000-4000-8000-000000000001','pricingMode','fixed','quantityThousandths','1000',
      'priceId','49480000-0000-4000-8000-000000000001','expectedLineTotalCents','2500'))),3,
    '49400000-0000-4000-8000-000000000003','49420000-0000-4000-8000-000000000004'))->>'code',
  'sale_recorded','credit fixture sale is created through canonical v3 sale operation');
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000003');
select is(public.record_credit_repayment(pg_temp.refund_preview_env(2,'49460000-0000-4000-8000-000000000009',
  'credit.repayment.record',jsonb_build_object('repaymentId','49540000-0000-4000-8000-000000000001',
    'customerId','494a0000-0000-4000-8000-000000000001','method','card','amountCents','2000','terminalApproved',true),
  1,'49400000-0000-4000-8000-000000000003','49420000-0000-4000-8000-000000000004'))->>'code',
  'repayment_recorded','canonical card repayment reduces the source credit obligation and establishes reimbursement capacity');

select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select set_config('test.refund_preview_initial_revision',
  public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->>'revision',true);
reset role;
insert into refund_preview_fact_snapshot select jsonb_build_object(
  'operations',(select count(*) from public.operations where shop_id='49410000-0000-4000-8000-000000000001'),
  'authorizations',(select count(*) from private.sale_refund_authorizations where shop_id='49410000-0000-4000-8000-000000000001'),
  'amendments',(select count(*) from public.sale_amendments where shop_id='49410000-0000-4000-8000-000000000001'),
  'cash',(select count(*) from public.cash_movements where shop_id='49410000-0000-4000-8000-000000000001'),
  'inventory',(select count(*) from public.inventory_movements where shop_id='49410000-0000-4000-8000-000000000001'),
  'obligations',(select count(*) from public.credit_obligations where shop_id='49410000-0000-4000-8000-000000000001'),
  'repayments',(select count(*) from public.credit_repayments where shop_id='49410000-0000-4000-8000-000000000001'),
  'repayment_allocations',(select count(*) from public.credit_repayment_allocations where shop_id='49410000-0000-4000-8000-000000000001'),
  'reductions',(select count(*) from private.credit_obligation_reductions where shop_id='49410000-0000-4000-8000-000000000001'),
  'payout_reimbursements',(select count(*) from private.sale_refund_payout_reimbursements where shop_id='49410000-0000-4000-8000-000000000001'));

set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is(public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->>'eligible',
  'true','actual SQL preview marks a fully refundable sale eligible');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->>'maximumRefundCents'),
  '2500','actual SQL preview returns exact maximum in integer cents');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->'lines'->0->>'remainingEligibleQuantityThousandths'),
  '1000','actual SQL preview returns canonical remaining quantity');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->'creditConstraints'->>'obligationExists'),
  'false','cash sale preview correctly reports no credit obligation');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000002')->'creditConstraints'->>'remainingAfterRefundReservationsCents'),
  '500','preview reads the checked credit obligation after its canonical repayment');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000002')->'creditConstraints'->>'cardReimbursementCapacityCents'),
  '2000','preview derives card reimbursement capacity from canonical repayment allocations');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000002',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000002','expectedRevision',
    (public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000002')->>'revision')::bigint,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000002',
      'reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','0','cardReversalCents','0','creditReversalCents','2500'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','2000'),'stockEffectAck','none','reasonCode','customer_return'))
    ->'planPreview'->>'denialReasonCode'),null::text,'credit reversal follows debt-first reduction before reimbursing the repaid excess');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000002',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000002','expectedRevision',
    (public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000002')->>'revision')::bigint,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000002',
      'reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','0','cardReversalCents','0','creditReversalCents','2500'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','2001'),'stockEffectAck','none','reasonCode','customer_return'))
    ->'planPreview'->>'denialReasonCode'),'credit_reimbursement_invalid','credit plan rejects reimbursement beyond canonical repayment capacity');

create temp table refund_preview_missing(result jsonb);
insert into refund_preview_missing select public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','4945ffff-0000-4000-8000-000000000001');
select is((select result->>'eligible' from refund_preview_missing),'false','missing sale is ineligible');
select is((select result->>'denialReasonCode' from refund_preview_missing),'sale_not_found','missing sale has canonical denial code');
select ok((select result ?& array['contractVersion','asOf','saleId','saleReference','revision','eligible','denialReasonCode',
  'maximumRefundCents','potentialAfterReservationReleaseCents','lines','tenders','creditConstraints','authorizationHistory',
  'existingAuthorization','planPreview'] and result->'saleId'='null'::jsonb and result->'saleReference'='null'::jsonb
  and result->'lines'='[]'::jsonb and result->>'maximumRefundCents'='0'
  and result->'tenders'=jsonb_build_object('cashCents','0','cardCents','0','creditCents','0') from refund_preview_missing),
  'actual missing-sale SQL response is complete and has only null/empty/zero sale fields');
select is((select array_agg(keys.key order by keys.key) from refund_preview_missing,
  jsonb_object_keys(result) as keys(key)),
  array['asOf','authorizationHistory','contractVersion','creditConstraints','denialReasonCode','eligible','existingAuthorization',
    'lines','maximumRefundCents','planPreview','potentialAfterReservationReleaseCents','revision','saleId','saleReference','tenders']::text[],
  'actual missing-sale response uses the exact strict preview key set');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000002','49450000-0000-4000-8000-000000000001')-'asOf'),
  (select result-'asOf' from refund_preview_missing),'cross-shop sale reference is indistinguishable from a missing sale');

-- 0.333 * 2500 cents is 832.5, rounded to 833 cents by the canonical formula.
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000001','expectedRevision',current_setting('test.refund_preview_initial_revision')::bigint,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000001',
      'reverseQuantityThousandths','333','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','833','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','partial_return'))
    ->'planPreview'->>'refundAmountCents'),'833','plan preview uses exact cumulative integer-cent rounding');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000001','expectedRevision',current_setting('test.refund_preview_initial_revision')::bigint,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000001',
      'reverseQuantityThousandths','333','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','832','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','partial_return'))
    ->'planPreview'->>'denialReasonCode'),'refund_tender_allocation_invalid','plan preview rejects a one-cent tender mismatch');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000001','expectedRevision',current_setting('test.refund_preview_initial_revision')::bigint,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000001',
      'reverseQuantityThousandths','333','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','832','cardReversalCents','0','creditReversalCents','1'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','partial_return'))
    ->'planPreview'->>'denialReasonCode'),'refund_tender_allocation_invalid','cash sale cannot allocate refund credit beyond its canonical credit-tender capacity');

-- Preview reads are verified against the full canonical fact snapshot.
reset role;
select is((select facts from refund_preview_fact_snapshot),(select jsonb_build_object(
  'operations',(select count(*) from public.operations where shop_id='49410000-0000-4000-8000-000000000001'),
  'authorizations',(select count(*) from private.sale_refund_authorizations where shop_id='49410000-0000-4000-8000-000000000001'),
  'amendments',(select count(*) from public.sale_amendments where shop_id='49410000-0000-4000-8000-000000000001'),
  'cash',(select count(*) from public.cash_movements where shop_id='49410000-0000-4000-8000-000000000001'),
  'inventory',(select count(*) from public.inventory_movements where shop_id='49410000-0000-4000-8000-000000000001'),
  'obligations',(select count(*) from public.credit_obligations where shop_id='49410000-0000-4000-8000-000000000001'),
  'repayments',(select count(*) from public.credit_repayments where shop_id='49410000-0000-4000-8000-000000000001'),
  'repayment_allocations',(select count(*) from public.credit_repayment_allocations where shop_id='49410000-0000-4000-8000-000000000001'),
  'reductions',(select count(*) from private.credit_obligation_reductions where shop_id='49410000-0000-4000-8000-000000000001'),
  'payout_reimbursements',(select count(*) from private.sale_refund_payout_reimbursements where shop_id='49410000-0000-4000-8000-000000000001'))),
  'preview creates zero operations, reservations, ledger, cash, inventory, or credit facts');

set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
insert into refund_preview_auth_capture select public.sale_refund_authorize(pg_temp.refund_preview_env(5,
  '49460000-0000-4000-8000-000000000002','sale.refund.authorize',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000001','expectedRevision',current_setting('test.refund_preview_initial_revision')::bigint,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000001',
      'reverseQuantityThousandths','333','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','833','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','partial_return')));
select is((select result->>'code' from refund_preview_auth_capture),'refund_authorized',
  'canonical authorization independently accepts the currently eligible plan');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->'existingAuthorization'->>'state'),
  'authorized','preview reports the newly reserved authorization');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->'lines'->0->>'reservedQuantityThousandths'),
  '333','preview reports reserved quantity');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->>'maximumRefundCents'),
  '0','an existing open refund reservation prevents overlapping eligible value');
insert into refund_preview_auth_capture select public.sale_refund_authorize(pg_temp.refund_preview_env(6,
  '49460000-0000-4000-8000-000000000003','sale.refund.authorize',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000001','expectedRevision',current_setting('test.refund_preview_initial_revision')::bigint,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000001',
      'reverseQuantityThousandths','333','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','833','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','partial_return')));
select is((select result->>'code' from refund_preview_auth_capture where result->>'code'='refund_authorization_open'),'refund_authorization_open',
  'canonical writer independently rejects another overlapping refund plan');

select set_config('test.refund_preview_authorization_id',
  (select result->'metadata'->'entity_refs'->0->>'id' from refund_preview_auth_capture where result->>'code'='refund_authorized'),true);
insert into refund_preview_attempt_capture select public.sale_refund_attempt_start(pg_temp.refund_preview_env(7,
  '49460000-0000-4000-8000-000000000004','sale.refund.attempt_start',
  jsonb_build_object('authorizationId',current_setting('test.refund_preview_authorization_id'),
    'method','cash','expectedAmountCents','833')));
select is((select result->>'code' from refund_preview_attempt_capture),'refund_attempt_started',
  'canonical attempt start accepts the authorized cash leg');
select set_config('test.refund_preview_attempt_id',
  (select result->'metadata'->'entity_refs'->1->>'id' from refund_preview_attempt_capture where result->>'code'='refund_attempt_started'),true);
select is((public.sale_refund_attempt_report(pg_temp.refund_preview_env(8,'49460000-0000-4000-8000-000000000005',
  'sale.refund.attempt_report',jsonb_build_object('attemptId',current_setting('test.refund_preview_attempt_id'),'outcome','executed')))->>'code'),
  'refund_attempt_reported','canonical attempt report records the physical execution');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->'existingAuthorization'->>'state'),
  'executed','execution advances the canonical reservation state');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->'lines'->0->>'reservedQuantityThousandths'),
  '333','executed refund continues reserving its quantity until finalization');
select is((public.sale_refund_finalize(pg_temp.refund_preview_env(9,'49460000-0000-4000-8000-000000000006',
  'sale.refund.finalize',jsonb_build_object('authorizationId',current_setting('test.refund_preview_authorization_id'))))->>'code'),
  'refund_completed','canonical finalization completes the partial refund');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->'lines'->0->>'refundedQuantityThousandths'),
  '333','preview reports the completed partial refund quantity');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->'lines'->0->>'remainingEligibleQuantityThousandths'),
  '667','preview reports the remaining refundable quantity after partial completion');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000001','expectedRevision',current_setting('test.refund_preview_initial_revision')::bigint,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000001',
      'reverseQuantityThousandths','333','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','833','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','partial_return'))
    ->'planPreview'->>'denialReasonCode'),'sale_revision_conflict','plan preview rejects the stale pre-finalization revision');
select is((public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000001','expectedRevision',
    (public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')->>'revision')::bigint,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000001',
      'reverseQuantityThousandths','668','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1670','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','partial_return'))
    ->'planPreview'->>'denialReasonCode'),'refund_line_not_effective','plan preview rejects quantity beyond the residual eligible amount');

insert into refund_preview_auth_capture select public.sale_refund_authorize(pg_temp.refund_preview_env(10,
  '49460000-0000-4000-8000-000000000007','sale.refund.authorize',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000001','expectedRevision',current_setting('test.refund_preview_initial_revision')::bigint,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000001',
      'reverseQuantityThousandths','333','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','833','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','none','reasonCode','partial_return')));
select is((select result->>'code' from refund_preview_auth_capture where result->>'code'='sale_revision_conflict'),'sale_revision_conflict',
  'canonical authorization independently rejects the stale pre-finalization revision');

select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000002');
select throws_ok($$select public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')$$,
  '42501','not_authorized','revoked Owner cannot read the refund preview');

reset role;
-- Force all deferred conservation and provenance constraints while the
-- successful refund facts still exist; the enclosing fixture then rolls back.
set constraints all immediate;

select * from finish();
rollback;
