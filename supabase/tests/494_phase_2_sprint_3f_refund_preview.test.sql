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

-- Sprint 4B digital events use the canonical digital-sale, correction and
-- refund writers. These fixtures remain inside this rollback-only pgTAP
-- transaction; transaction dates are assigned by the writers from their
-- real execution time and Africa/Johannesburg session business date.
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is(public.set_digital_sale_policy('49410000-0000-4000-8000-000000000001',true,'1000000',0)->>'code',
  'policy_recorded','Owner enables the accepted online digital sale path');
select lives_ok($$select public.create_product('49470000-0000-4000-8000-000000000002','49410000-0000-4000-8000-000000000001',
  'Digital source for correction','digital_service','each','entered_at_sale',null,null)$$,
  'canonical product writer creates the digital correction source');
select lives_ok($$select public.create_product('49470000-0000-4000-8000-000000000004','49410000-0000-4000-8000-000000000001',
  'Digital refund source','digital_service','each','entered_at_sale',null,null)$$,
  'canonical product writer creates the completed-refund source');
select lives_ok($$select public.create_product('49470000-0000-4000-8000-000000000005','49410000-0000-4000-8000-000000000001',
  'Digital pending-refund source','digital_service','each','entered_at_sale',null,null)$$,
  'canonical product writer creates the pending-refund source');
select is(public.record_digital_sale(pg_temp.refund_preview_env(20,'49460000-0000-4000-8000-000000000010','sale.create',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000003',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','49520000-0000-4000-8000-000000000003','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49530000-0000-4000-8000-000000000003',
      'productId','49470000-0000-4000-8000-000000000002','pricingMode','entered_at_sale',
      'quantityThousandths','1000','unitPriceCents','500'),
      jsonb_build_object('lineId','49530000-0000-4000-8000-000000000006',
      'productId','49470000-0000-4000-8000-000000000002','pricingMode','entered_at_sale',
      'quantityThousandths','1000','unitPriceCents','500'))),2))->>'code',
  'sale_recorded','canonical digital writer records two 500-cent source lines');
select is(public.correct_sale(pg_temp.refund_preview_env(21,'49460000-0000-4000-8000-000000000011','sale.correct',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000003','expectedRevision',0,
    'lineCorrections',jsonb_build_array(
      jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000003',
        'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','49470000-0000-4000-8000-000000000002',
          'quantityThousandths','1000','pricingMode','entered_at_sale','unitPriceCents','200')),
      jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000006',
        'reverseQuantityThousandths','1000','replacement',jsonb_build_object('productId','49470000-0000-4000-8000-000000000002',
          'quantityThousandths','1000','pricingMode','entered_at_sale','unitPriceCents','800'))),
    'effectiveTenderCents',jsonb_build_object('cash','1000','card','0','credit','0'),'stockEffectAck','none')))->>'code',
  'sale_corrected','canonical correction records offsetting signed digital line effects without changing sale principal');
select is(public.record_digital_sale(pg_temp.refund_preview_env(22,'49460000-0000-4000-8000-000000000012','sale.create',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000004',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','49520000-0000-4000-8000-000000000004','method','cash','amountCents','500')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49530000-0000-4000-8000-000000000004',
      'productId','49470000-0000-4000-8000-000000000004','pricingMode','entered_at_sale',
      'quantityThousandths','1000','unitPriceCents','500'))),2))->>'code',
  'sale_recorded','canonical digital writer records a 500-cent refund scenario');
create temporary table s4b_digital_refund_auth(result jsonb);
insert into s4b_digital_refund_auth select public.sale_refund_authorize(pg_temp.refund_preview_env(23,
  '49460000-0000-4000-8000-000000000013','sale.refund.authorize',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000004','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000004',
      'reverseQuantityThousandths','1000','returnDisposition','digital')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','500','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),
    'stockEffectAck','none','reasonCode','customer_return')));
select is((select result->>'code' from s4b_digital_refund_auth),'refund_authorized',
  'canonical refund writer authorizes the digital refund principal');
select set_config('test.s4b_digital_refund_authorization_id',
  (select result->'metadata'->'entity_refs'->0->>'id' from s4b_digital_refund_auth),true);
create temporary table s4b_digital_refund_attempt(result jsonb);
insert into s4b_digital_refund_attempt select public.sale_refund_attempt_start(pg_temp.refund_preview_env(24,
  '49460000-0000-4000-8000-000000000014','sale.refund.attempt_start',
  jsonb_build_object('authorizationId',current_setting('test.s4b_digital_refund_authorization_id'),
    'method','cash','expectedAmountCents','500')));
select is((select result->>'code' from s4b_digital_refund_attempt),'refund_attempt_started',
  'cash attempt starts against the canonical digital refund authorization');
select is((public.sale_refund_attempt_report(pg_temp.refund_preview_env(25,'49460000-0000-4000-8000-000000000015',
  'sale.refund.attempt_report',jsonb_build_object('attemptId',
    (select result->'metadata'->'entity_refs'->1->>'id' from s4b_digital_refund_attempt),'outcome','executed')))->>'code'),
  'refund_attempt_reported','canonical writer records the executed digital refund leg');
select is((public.sale_refund_finalize(pg_temp.refund_preview_env(26,'49460000-0000-4000-8000-000000000016',
  'sale.refund.finalize',jsonb_build_object('authorizationId',current_setting('test.s4b_digital_refund_authorization_id'))))->>'code'),
  'refund_completed','canonical finalizer completes the digital refund');
select is(public.record_digital_sale(pg_temp.refund_preview_env(27,'49460000-0000-4000-8000-000000000017','sale.create',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000005',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','49520000-0000-4000-8000-000000000005','method','cash','amountCents','400')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49530000-0000-4000-8000-000000000005',
      'productId','49470000-0000-4000-8000-000000000005','pricingMode','entered_at_sale',
      'quantityThousandths','1000','unitPriceCents','400'))),2))->>'code',
  'sale_recorded','canonical digital writer records the pending-refund sale');
create temporary table s4b_digital_pending_auth(result jsonb);
insert into s4b_digital_pending_auth select public.sale_refund_authorize(pg_temp.refund_preview_env(28,
  '49460000-0000-4000-8000-000000000018','sale.refund.authorize',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000005','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000005',
      'reverseQuantityThousandths','1000','returnDisposition','digital')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','400','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),
    'stockEffectAck','none','reasonCode','customer_return')));
select is((select result->>'code' from s4b_digital_pending_auth),'refund_authorized',
  'second digital refund remains in authorized pending state');

-- Sprint 4B composes the canonical completed refund and credit repayment readers.
create temporary table s4b_refund_report on commit drop as
select public.owner_financial_performance_v1('49410000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='49440000-0000-4000-8000-000000000001'),
  (select business_date+1 from public.shop_sessions where id='49440000-0000-4000-8000-000000000001')) value;
create temporary table s4b_period_day on commit drop as
select public.owner_financial_performance_v1('49410000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='49440000-0000-4000-8000-000000000001'),
  (select business_date+1 from public.shop_sessions where id='49440000-0000-4000-8000-000000000001')) value;
create temporary table s4b_period_two_dates on commit drop as
select public.owner_financial_performance_v1('49410000-0000-4000-8000-000000000001',
  (select business_date-1 from public.shop_sessions where id='49440000-0000-4000-8000-000000000001'),
  (select business_date+1 from public.shop_sessions where id='49440000-0000-4000-8000-000000000001')) value;
create temporary table s4b_period_empty_date on commit drop as
select public.owner_financial_performance_v1('49410000-0000-4000-8000-000000000001',
  (select business_date-1 from public.shop_sessions where id='49440000-0000-4000-8000-000000000001'),
  (select business_date from public.shop_sessions where id='49440000-0000-4000-8000-000000000001')) value;
select is((select value->'revenue'->>'physicalNetRecognizedSalesCents' from s4b_period_two_dates),
  (select value->'revenue'->>'physicalNetRecognizedSalesCents' from s4b_period_day),
  'multi-date range includes the activity date and adds zero from the preceding zero-activity date');
select is((select value->'revenue'->>'digitalTransactionValueCents' from s4b_period_two_dates),
  (select value->'revenue'->>'digitalTransactionValueCents' from s4b_period_day),
  'multi-date aggregation preserves digital transaction value across a zero-activity date');
select is((select value->'operatingExpenses'->>'totalCents' from s4b_period_two_dates),
  (select value->'operatingExpenses'->>'totalCents' from s4b_period_day),
  'multi-date aggregation preserves operating-expense totals across a zero-activity date');
select is((select value->'revenue'->>'physicalNetRecognizedSalesCents' from s4b_period_empty_date),'0',
  'zero-activity reporting date is represented with exact zero sales');
select is((select value->'revenue'->>'digitalTransactionValueCents' from s4b_period_empty_date),'0',
  'zero-activity reporting date is represented with exact zero digital value');
select is((select value->'period'->>'from' from s4b_period_day),
  (select business_date::text from public.shop_sessions where id='49440000-0000-4000-8000-000000000001'),
  'start date is inclusive and returned unchanged in the contract');
select is((select value->'period'->>'toExclusive' from s4b_period_day),
  ((select business_date+1 from public.shop_sessions where id='49440000-0000-4000-8000-000000000001')::text),
  'end date is an exclusive boundary in the contract');
select is((select value->'revenue'->>'physicalNetRecognizedSalesCents' from s4b_period_day),'4167',
  'inclusive business date contains canonical physical sale less completed refund');
select is((select value->'revenue'->>'digitalTransactionValueCents' from s4b_period_day),'1400',
  'inclusive business date contains canonical digital gross, correction and refund effects');
select is((select value->'revenue'->>'physicalOriginalGrossCents' from s4b_refund_report),'5000',
  'Sprint 4B preserves both original physical sale principals');
select is((select value->'revenue'->>'completedRefundPrincipalCents' from s4b_refund_report),'833',
  'Sprint 4B subtracts only the canonically completed refund principal');
select is((select value->'revenue'->>'physicalNetRecognizedSalesCents' from s4b_refund_report),'4167',
  'Sprint 4B physical net sales equal gross sale principal less completed refund');
select is((select value->'revenue'->>'digitalOriginalGrossCents' from s4b_refund_report),'1900',
  'digital source-table oracle retains all three original transaction principals');
select is((select value->'revenue'->>'digitalSignedCorrectionEffectsCents' from s4b_refund_report),'0',
  'digital correction contributes offsetting signed line effects exactly once');
select is((select value->'revenue'->>'digitalCompletedRefundPrincipalCents' from s4b_refund_report),'500',
  'only the completed digital refund principal reverses digital transaction value');
select is((select value->'revenue'->>'digitalTransactionValueCents' from s4b_refund_report),'1400',
  'digital transaction value conserves original gross plus correction less completed refund');
select is((select value->'revenue'->>'digitalDisclosure' from s4b_refund_report),
  'Digital transaction value is original gross plus signed corrections less completed refund principal. It is shown separately; cost, commission, and principal-versus-agent treatment are unresolved.',
  'digital revenue disclosure keeps the unresolved accounting treatment explicit');
select ok((select value->'physicalCogs'->>'grossProfitCents' is null from s4b_refund_report),
  'digital transactions do not manufacture physical gross profit');
select is((select sum(l.line_total_cents)::text from public.sales s join public.sale_lines l
    on l.shop_id=s.shop_id and l.sale_id=s.id where s.shop_id='49410000-0000-4000-8000-000000000001'
      and l.product_kind='digital_service'),'1900','independent source oracle sums original digital sale lines');
select is((select sum(case when l.line_role='reversed' then -l.line_total_cents else l.line_total_cents end)::text
    from public.sale_amendments a join public.sale_amendment_lines l
      on l.shop_id=a.shop_id and l.amendment_id=a.id
    where a.shop_id='49410000-0000-4000-8000-000000000001' and a.amendment_kind='correction'
      and l.product_kind='digital_service'),'0','independent source oracle sums signed digital correction lines');
reset role;
select is((select sum(l.line_total_cents)::text from private.sale_refund_completions f
    join public.sale_amendment_lines l on l.shop_id=f.shop_id and l.amendment_id=f.amendment_id
    where f.shop_id='49410000-0000-4000-8000-000000000001'
      and f.sale_id='49450000-0000-4000-8000-000000000004'
      and l.product_kind='digital_service' and l.line_role='reversed'),'500',
  'independent completion and amendment source oracle derives the digital refund principal');
select is((select count(*)::text from private.sale_refund_completions f
    where f.shop_id='49410000-0000-4000-8000-000000000001'
      and f.sale_id='49450000-0000-4000-8000-000000000005'),'0',
  'independent completion source oracle excludes the pending digital refund');
set local role authenticated;
select is((select value->'collections'->>'creditRepaymentsCollectedCents' from s4b_refund_report),'2000',
  'Sprint 4B reports the canonical card credit repayment as a collection');
select is((select value->'collections'->>'repaymentsAreRevenue' from s4b_refund_report),'false',
  'credit repayment is excluded from recognised revenue');
select is((select value->'collections'->>'cardRepaymentsCreateCashMovement' from s4b_refund_report),'false',
  'card credit repayment does not create a fictitious cash movement');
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

insert into refund_preview_auth_capture select public.sale_refund_authorize(pg_temp.refund_preview_env(11,
  '49460000-0000-4000-8000-000000000008','sale.refund.authorize',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000001',
    'expectedRevision',(public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001',
      '49450000-0000-4000-8000-000000000001')->>'revision')::bigint,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000001',
      'reverseQuantityThousandths','200','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','500','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),
    'stockEffectAck','none','reasonCode','customer_return')));
select is((select count(*)::integer from refund_preview_auth_capture where result->>'code'='refund_authorized'),
  2,'a second valid refund remains pending without a completed event');
create temporary table s4b_pending_refund_report on commit drop as
select public.owner_financial_performance_v1('49410000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='49440000-0000-4000-8000-000000000001'),
  (select business_date+1 from public.shop_sessions where id='49440000-0000-4000-8000-000000000001')) value;
select is((select value->'revenue'->>'completedRefundPrincipalCents' from s4b_pending_refund_report),'833',
  'pending refund authorization does not reduce recognised sales');
select is((select value->'revenue'->>'physicalNetRecognizedSalesCents' from s4b_pending_refund_report),'4167',
  'pending refund leaves physical net recognised sales unchanged');

-- Complete the accepted credit refund after the existing performance suite's
-- source and revenue assertions. The 2,500-cent obligation was repaid by 2,000
-- cents, so the 2,500-cent reversal reduces the remaining 500 and reimburses
-- 2,000 cents.
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
create temporary table s4c_credit_refund_auth(result jsonb);
insert into s4c_credit_refund_auth select public.sale_refund_authorize(pg_temp.refund_preview_env(12,
  '49460000-0000-4000-8000-000000000020','sale.refund.authorize',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000002','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000002',
      'reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','0','cardReversalCents','0','creditReversalCents','2500'),
    'reimbursementInstruction',jsonb_build_object('cashCents','2000','cardCents','0'),
    'stockEffectAck','none','reasonCode','customer_return')));
select is((select result->>'code' from s4c_credit_refund_auth),'refund_authorized',
  'canonical refund writer authorizes the exact credit-reversal plan');
select set_config('test.s4c_credit_refund_authorization_id',
  (select result->'metadata'->'entity_refs'->0->>'id' from s4c_credit_refund_auth),true);
create temporary table s4c_credit_refund_attempt(result jsonb);
insert into s4c_credit_refund_attempt select public.sale_refund_attempt_start(pg_temp.refund_preview_env(13,
  '49460000-0000-4000-8000-000000000021','sale.refund.attempt_start',
  jsonb_build_object('authorizationId',current_setting('test.s4c_credit_refund_authorization_id'),
    'method','cash','expectedAmountCents','2000')));
select is((select result->>'code' from s4c_credit_refund_attempt),'refund_attempt_started',
  'canonical refund lifecycle starts the exact 2,000-cent shop-cash reimbursement');
select is((public.sale_refund_attempt_report(pg_temp.refund_preview_env(14,'49460000-0000-4000-8000-000000000022',
  'sale.refund.attempt_report',jsonb_build_object('attemptId',
    (select result->'metadata'->'entity_refs'->1->>'id' from s4c_credit_refund_attempt),'outcome','executed')))->>'code'),
  'refund_attempt_reported','canonical refund lifecycle records the executed cash reimbursement');
select is((public.sale_refund_finalize(pg_temp.refund_preview_env(15,'49460000-0000-4000-8000-000000000023',
  'sale.refund.finalize',jsonb_build_object('authorizationId',current_setting('test.s4c_credit_refund_authorization_id'))))->>'code'),
  'refund_completed','canonical refund finalizer posts the credit obligation reduction after cash reimbursement');
reset role;
create temporary table s4c_credit_refund_oracle on commit drop as
select o.original_cents::numeric
  -coalesce((select sum(a.amount_cents::numeric) from public.credit_repayment_allocations a
    where a.shop_id=o.shop_id and a.obligation_id=o.id),0)
  -coalesce((select sum(r.amount_cents::numeric) from private.credit_obligation_reductions r
    where r.shop_id=o.shop_id and r.obligation_id=o.id),0) outstanding_cents
from public.credit_obligations o where o.shop_id='49410000-0000-4000-8000-000000000001'
  and o.sale_id='49450000-0000-4000-8000-000000000002';
grant select on s4c_credit_refund_oracle to authenticated;
select is((select outstanding_cents::text from s4c_credit_refund_oracle),'0',
  'independent obligation, allocation and reduction source rows net to zero exactly');
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is(public.owner_financial_position_v1('49410000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='49440000-0000-4000-8000-000000000001'))
  ->'customerReceivables'->>'classification','CONFIRMED',
  'canonical repayment and refund-reduction lifecycle yields a confirmed receivable report');
select is(public.owner_financial_position_v1('49410000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='49440000-0000-4000-8000-000000000001'))
  ->'customerReceivables'->>'outstandingCents',(select outstanding_cents::text from s4c_credit_refund_oracle),
  'reader applies the repayment and refund reduction exactly once using the independent exact-cent oracle');
select is(public.owner_financial_position_v1('49410000-0000-4000-8000-000000000001',
  (select business_date-1 from public.shop_sessions where id='49440000-0000-4000-8000-000000000001'))
  ->'customerReceivables'->>'outstandingCents','0',
  'credit sale, repayment and refund recorded on the session date are excluded before that date');
reset role;

select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000002');
select throws_ok($$select public.owner_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001','49450000-0000-4000-8000-000000000001')$$,
  '42501','not_authorized','revoked Owner cannot read the refund preview');

reset role;

-- Policy-based Worker cash refund regression. The Worker uses the same
-- canonical sale amendment, attempt, completion and cash movement writers.
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is(public.owner_set_refund_policy_v1('49410000-0000-4000-8000-000000000001',10,'10000','20000','50000',
  array['customer_return'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,false,
  array['outside_policy'],array['fraud'],2)->>'code','refund_policy_saved',
  'Owner creates the first shop-scoped refund policy version');
select is(public.owner_set_refund_worker_authority_v1('49410000-0000-4000-8000-000000000001',
  '49400000-0000-4000-8000-000000000003','10000','20000',true)->>'code','worker_refund_authority_saved',
  'Owner delegates bounded cash refund authority to the active Worker');
select is(public.owner_set_refund_policy_v2('49410000-0000-4000-8000-000000000001',10,'10000','20000','50000',
  array['customer_return'],array['returned_sellable','returned_damaged','returned_expired','not_returned'],false,true,
  array['outside_policy'],array['fraud'],2,false)->>'code','invalid_policy',
  'card-funded cash refunds require an explicit Owner confirmation of applicable card rules');
select lives_ok($$select public.create_product('49470000-0000-4000-8000-000000000050','49410000-0000-4000-8000-000000000001',
  'Policy refund source','physical','each','fixed','49480000-0000-4000-8000-000000000050',1000)$$,
  'canonical catalogue writer creates a physical refund source product');
select is(public.inventory_opening_balance(pg_temp.refund_preview_env(50,'49490000-0000-4000-8000-000000000050','inventory.opening_balance',
  jsonb_build_object('openingId','49500000-0000-4000-8000-000000000050','lines',jsonb_build_array(jsonb_build_object(
    'lineId','49510000-0000-4000-8000-000000000050','productId','49470000-0000-4000-8000-000000000050','quantityThousandths','1000')))))->>'code',
  'opening_recorded','canonical inventory writer establishes the refundable physical unit');
select is(public.create_sale(pg_temp.refund_preview_env(51,'49460000-0000-4000-8000-000000000050','sale.create',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000050',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','49520000-0000-4000-8000-000000000050','method','cash','amountCents','1000')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49530000-0000-4000-8000-000000000050',
      'productId','49470000-0000-4000-8000-000000000050','pricingMode','fixed','quantityThousandths','1000',
      'priceId','49480000-0000-4000-8000-000000000050','expectedLineTotalCents','1000'))),2))->>'code',
  'sale_recorded','canonical cash sale establishes original cash tender and refundable line');
create temporary table policy_worker_refund_auth(result jsonb);
grant insert,select on policy_worker_refund_auth to authenticated;
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000003');
select is(public.worker_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001',
  '49450000-0000-4000-8000-000000000050')->>'eligible','true',
  'same-shop Worker can read the canonical sale eligibility preview');
insert into policy_worker_refund_auth select public.sale_refund_authorize(pg_temp.refund_preview_env(50,
  '49460000-0000-4000-8000-000000000051','sale.refund.authorize',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000050','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000050',
      'reverseQuantityThousandths','1000','returnDisposition','not_returned')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','1000','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),
    'stockEffectAck','none','reasonCode','customer_return'),1,
  '49400000-0000-4000-8000-000000000003','49420000-0000-4000-8000-000000000004'));
select is((select result->>'code' from policy_worker_refund_auth),'refund_authorized',
  'within-policy Worker authorizes the refund without an Owner approval operation');
select set_config('test.policy_worker_authorization_id',(select result->'metadata'->'entity_refs'->0->>'id' from policy_worker_refund_auth),true);
reset role;
select is((select a.authorized_role::text from private.sale_refund_authorizations a
  where a.id=current_setting('test.policy_worker_authorization_id')::uuid),'worker',
  'authorization provenance identifies the actual delegated Worker');
select is((select count(*)::integer from private.sale_refund_authorization_legs l
  where l.authorization_id=current_setting('test.policy_worker_authorization_id')::uuid and l.method='cash'),1,
  'policy authorization creates exactly one physical cash payout leg');
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000003');
create temporary table policy_worker_refund_attempt(result jsonb);
grant insert,select on policy_worker_refund_attempt to authenticated;
insert into policy_worker_refund_attempt select public.sale_refund_attempt_start(pg_temp.refund_preview_env(51,'49460000-0000-4000-8000-000000000052',
  'sale.refund.attempt_start',jsonb_build_object('authorizationId',current_setting('test.policy_worker_authorization_id'),
    'method','cash','expectedAmountCents','1000'),1,'49400000-0000-4000-8000-000000000003',
  '49420000-0000-4000-8000-000000000004'));
select is((select result->>'code' from policy_worker_refund_attempt),'refund_attempt_started',
  'Worker starts the exact authorized physical cash amount');
reset role;
select set_config('test.policy_worker_attempt_id',
  (select result->'metadata'->'entity_refs'->1->>'id' from policy_worker_refund_attempt),true);
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000003');
select is((public.sale_refund_attempt_report(pg_temp.refund_preview_env(52,'49460000-0000-4000-8000-000000000053',
  'sale.refund.attempt_report',jsonb_build_object('attemptId',current_setting('test.policy_worker_attempt_id'),'outcome','executed'),1,
  '49400000-0000-4000-8000-000000000003','49420000-0000-4000-8000-000000000004'))->>'code'),
  'refund_attempt_reported','Worker reports the physical handover outcome through the canonical attempt reporter');
select is((select t->>'action' from jsonb_array_elements(public.refund_execution_tasks(
  '49410000-0000-4000-8000-000000000001')->'tasks') t
  where t->>'authorizationId'=current_setting('test.policy_worker_authorization_id')),'finalize',
  'the Worker task reader exposes canonical finalization after an executed payout report');
select is((public.sale_refund_finalize(pg_temp.refund_preview_env(53,'49460000-0000-4000-8000-000000000054',
  'sale.refund.finalize',jsonb_build_object('authorizationId',current_setting('test.policy_worker_authorization_id')),1,
  '49400000-0000-4000-8000-000000000003','49420000-0000-4000-8000-000000000004'))->>'code'),
  'refund_completed','Worker finalization creates the canonical completed refund amendment');
select is((select count(*)::integer from jsonb_array_elements(public.refund_execution_tasks(
  '49410000-0000-4000-8000-000000000001')->'tasks') t
  where t->>'authorizationId'=current_setting('test.policy_worker_authorization_id')),'0',
  'completed Worker refund disappears from the unfinished payout/finalization queue');
reset role;
select is((select count(*)::integer from public.cash_movements m join private.sale_refund_payouts p
  on p.shop_id=m.shop_id and p.id=m.sale_refund_payout_id where p.authorization_id=current_setting('test.policy_worker_authorization_id')::uuid
    and m.movement_type='cash_refund' and m.delta_cents=-1000),1,
  'completed cash refund creates exactly one 1,000-cent till outflow');
select is((select count(*)::integer from private.sale_refund_payouts p
  where p.authorization_id=current_setting('test.policy_worker_authorization_id')::uuid and p.method='cash'),1,
  'completed Worker refund has one cash payout record and no digital payout');
select is((select count(*)::integer from public.sale_amendment_tenders t join public.sale_amendments a
  on a.shop_id=t.shop_id and a.id=t.amendment_id where a.sale_id='49450000-0000-4000-8000-000000000050'
    and t.tender_type='cash' and t.amount_cents=1000),1,
  'sale amendment preserves the original cash tender reversal as a separate fact');

select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is(public.owner_set_refund_policy_v1('49410000-0000-4000-8000-000000000001',10,'10000','20000','50000',
  array['customer_return'],array['returned_sellable','returned_damaged','returned_expired','not_returned','digital'],false,false,
  array['customer_return'],array['fraud'],2)->>'code','refund_policy_saved',
  'Owner changes policy prospectively and configures an approval reason');
select lives_ok($$select public.create_product('49470000-0000-4000-8000-000000000052','49410000-0000-4000-8000-000000000001',
  'Exception refund source','digital_service','each','entered_at_sale',null,null)$$,
  'canonical catalogue writer creates a new digital refund source');
select is(public.record_digital_sale(pg_temp.refund_preview_env(55,'49460000-0000-4000-8000-000000000055','sale.create',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000052',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','49520000-0000-4000-8000-000000000052','method','cash','amountCents','500')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49530000-0000-4000-8000-000000000052',
      'productId','49470000-0000-4000-8000-000000000052','pricingMode','entered_at_sale',
      'quantityThousandths','1000','unitPriceCents','500'))),2))->>'code','sale_recorded',
  'canonical digital sale writer creates the Owner-exception scenario');
create temporary table policy_worker_exception(result jsonb);
grant insert,select on policy_worker_exception to authenticated;
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000003');
insert into policy_worker_exception select public.sale_refund_authorize(pg_temp.refund_preview_env(54,
  '49460000-0000-4000-8000-000000000056','sale.refund.authorize',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000052','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000052',
      'reverseQuantityThousandths','1000','returnDisposition','digital')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','500','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),
    'stockEffectAck','none','reasonCode','customer_return'),1,
  '49400000-0000-4000-8000-000000000003','49420000-0000-4000-8000-000000000004'));
select is((select result->>'code' from policy_worker_exception),'refund_approval_pending',
  'policy escalation creates a genuine pending exception request instead of an authorization');
select set_config('test.policy_worker_request_id',
  (select result->'metadata'->'entity_refs'->0->>'id' from policy_worker_exception),true);
reset role;
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is((select request->'items'->0->>'productName'
  from jsonb_array_elements(public.owner_refund_approval_queue_v1('49410000-0000-4000-8000-000000000001')) request
  where request->>'requestId'=current_setting('test.policy_worker_request_id')),'Exception refund source',
  'Owner approval queue resolves requested item identity from the canonical sale line');
reset role;
select is((select count(*)::integer from private.sale_refund_authorizations a where a.sale_id='49450000-0000-4000-8000-000000000052'),0,
  'pending Owner approval creates no authorization, payout leg, or completed refund');
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000003');
select is(public.owner_set_refund_policy_v1('49410000-0000-4000-8000-000000000001',10,'10000','20000','50000',
  array['customer_return'],array['digital'],false,false,array[]::text[],array[]::text[],2)->>'code','not_authorized',
  'Worker cannot edit Owner refund policy');
reset role;
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is(public.owner_decide_refund_approval_v1('49410000-0000-4000-8000-000000000001',
  current_setting('test.policy_worker_request_id')::uuid,'approved','reviewed exception')->>'code','refund_approval_granted',
  'Owner approves the specific eligible exception request');
select is(public.owner_refund_approval_queue_v1('49410000-0000-4000-8000-000000000001') @> jsonb_build_array(
  jsonb_build_object('requestId',current_setting('test.policy_worker_request_id')::uuid,'state','approved')),true,
  'Owner queue exposes the approved request until the Worker submits it');
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000003');
insert into policy_worker_exception select public.sale_refund_authorize(pg_temp.refund_preview_env(55,
  '49460000-0000-4000-8000-000000000057','sale.refund.authorize',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000052','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000052',
      'reverseQuantityThousandths','1000','returnDisposition','digital')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','500','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),
    'stockEffectAck','none','reasonCode','customer_return'),1,
  '49400000-0000-4000-8000-000000000003','49420000-0000-4000-8000-000000000004'));
select is((select result->>'code' from policy_worker_exception where result->>'code'='refund_authorized'),
  'refund_authorized','approved Worker exception authorizes only after canonical revalidation');
reset role;
select is((select state from private.sale_refund_approval_requests where id=current_setting('test.policy_worker_request_id')::uuid),
  'used','approved request is consumed once by the canonical Worker authorization');

-- Owner-approved exceptions expire after 24 hours. Expiry is recorded,
-- releases the reservation, and does not create a refund authorization.
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is(public.record_digital_sale(pg_temp.refund_preview_env(60,'49460000-0000-4000-8000-000000000060','sale.create',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000060',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','49520000-0000-4000-8000-000000000060','method','cash','amountCents','500')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49530000-0000-4000-8000-000000000060',
      'productId','49470000-0000-4000-8000-000000000052','pricingMode','entered_at_sale',
      'quantityThousandths','1000','unitPriceCents','500'))),2))->>'code','sale_recorded',
  'canonical digital sale supplies a separate expiring-approval scenario');
create temporary table policy_worker_expiry_exception(result jsonb);
grant insert,select on policy_worker_expiry_exception to authenticated;
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000003');
insert into policy_worker_expiry_exception select public.sale_refund_authorize(pg_temp.refund_preview_env(56,
  '49460000-0000-4000-8000-000000000061','sale.refund.authorize',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000060','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000060',
      'reverseQuantityThousandths','1000','returnDisposition','digital')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','500','cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),
    'stockEffectAck','none','reasonCode','customer_return'),1,
  '49400000-0000-4000-8000-000000000003','49420000-0000-4000-8000-000000000004'));
select is((select result->>'code' from policy_worker_expiry_exception),'refund_approval_pending',
  'Worker exception reserves the exact cash authority while awaiting Owner review');
select set_config('test.policy_worker_expiry_request_id',
  (select result->'metadata'->'entity_refs'->0->>'id' from policy_worker_expiry_exception),true);
reset role;
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is(public.owner_decide_refund_approval_v1('49410000-0000-4000-8000-000000000001',
  current_setting('test.policy_worker_expiry_request_id')::uuid,'approved','bounded test approval')->>'code',
  'refund_approval_granted','Owner approves the second exception without authorizing payout');
reset role;
update private.sale_refund_approval_requests
  set created_at=clock_timestamp()-interval '25 hours',expires_at=clock_timestamp()-interval '1 hour'
  where id=current_setting('test.policy_worker_expiry_request_id')::uuid;
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000003');
select is(public.worker_refund_request_status_v1('49410000-0000-4000-8000-000000000001') @> jsonb_build_array(
  jsonb_build_object('requestId',current_setting('test.policy_worker_expiry_request_id')::uuid,'state','expired')),
  true,'Worker status reader stamps and reports expiry instead of showing an elapsed request as active');
reset role;
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is(public.owner_refund_approval_queue_v1('49410000-0000-4000-8000-000000000001') @> jsonb_build_array(
  jsonb_build_object('requestId',current_setting('test.policy_worker_expiry_request_id')::uuid,'state','expired')),
  true,'Owner queue and Worker status reader report the same expired approval state');
reset role;
select is((select count(*)::integer from private.sale_refund_approval_expirations
  where request_id=current_setting('test.policy_worker_expiry_request_id')::uuid),1,
  'expiry creates one immutable audit event');
select is((select count(*)::integer from private.sale_refund_approval_requests
  where id=current_setting('test.policy_worker_expiry_request_id')::uuid and state='expired'),1,
  'expired exception releases its pending/approved reservation state');
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is(public.owner_decide_refund_approval_v1('49410000-0000-4000-8000-000000000001',
  current_setting('test.policy_worker_expiry_request_id')::uuid,'approved','too late')->>'code',
  'refund_approval_expired','Owner cannot approve an expired reservation');
reset role;

-- Historical reader stress fixtures: duplicate the valid sale/policy/request
-- relationship but use direct inserts only to exercise bounded queue reads.
-- They are not workflow evidence and roll back with this entire pgTAP file.
insert into private.sale_refund_approval_requests(
  shop_id,id,sale_id,worker_user_id,policy_version,business_date,request_payload,
  payload_fingerprint,requested_cash_cents,escalation_code,state,created_at,
  decided_by,decided_at,expires_at
)
select '49410000-0000-4000-8000-000000000001',
  md5('owner-queue-fixture-'||i::text)::uuid,
  '49450000-0000-4000-8000-000000000052',
  '49400000-0000-4000-8000-000000000003',1,current_date,
  (select request_payload from private.sale_refund_approval_requests
    where id=current_setting('test.policy_worker_request_id')::uuid),
  md5('owner-queue-a-'||i::text)||md5('owner-queue-b-'||i::text),100,
  case when i<=125 then 'test_queue_open' else 'test_queue_terminal' end,
  case when i<=125 then 'pending' else 'declined' end,
  clock_timestamp()+interval '1 day'-make_interval(secs=>case when i<=125 then i else i-125 end),
  case when i<=125 then null else '49400000-0000-4000-8000-000000000001'::uuid end,
  case when i<=125 then null else clock_timestamp()+interval '1 day'-make_interval(secs=>case when i<=125 then i else i-125 end)+interval '1 second' end,
  clock_timestamp()+interval '2 days'
from generate_series(1,250) i;
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is((select count(*)::integer from jsonb_array_elements(
  public.owner_refund_approval_queue_v1('49410000-0000-4000-8000-000000000001')) r
  where r->>'escalationCode'='test_queue_open'),125,
  'Owner queue retains every open request when more than 100 are present');
select is((select count(*)::integer from jsonb_array_elements(
  public.owner_refund_approval_queue_v1('49410000-0000-4000-8000-000000000001')) r
  where r->>'escalationCode'='test_queue_terminal'),100,
  'Owner queue returns only the latest 100 terminal requests');
select ok(public.owner_refund_approval_queue_v1('49410000-0000-4000-8000-000000000001') @>
  jsonb_build_array(jsonb_build_object('requestId',md5('owner-queue-fixture-126')::uuid)),
  'Owner queue includes newest terminal history item');
select ok(not (public.owner_refund_approval_queue_v1('49410000-0000-4000-8000-000000000001') @>
  jsonb_build_array(jsonb_build_object('requestId',md5('owner-queue-fixture-250')::uuid))),
  'Owner queue excludes terminal history older than the latest 100');
reset role;

-- A card-funded sale remains card tender in its original facts while any
-- permitted customer reimbursement is physically paid from shop cash.
reset role;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000001');
select is(public.owner_set_refund_policy_v2('49410000-0000-4000-8000-000000000001',10,'10000','20000','50000',
  array['customer_return'],array['returned_sellable','returned_damaged','returned_expired','not_returned','digital'],true,true,
  array['outside_policy'],array['fraud'],2,true)->>'code','refund_policy_saved',
  'Owner enables card-sale cash reimbursement only after explicit card-rule confirmation');
select lives_ok($$select public.create_product('49470000-0000-4000-8000-000000000053','49410000-0000-4000-8000-000000000001',
  'Card refund test service','digital_service','each','entered_at_sale',null,null)$$,
  'canonical catalogue writer creates a digital service for card-sale refund testing');
select is(public.record_digital_sale(pg_temp.refund_preview_env(56,'49460000-0000-4000-8000-000000000058','sale.create',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000053',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','49520000-0000-4000-8000-000000000053','method','card','amountCents','500','terminalApproved',true)),
    'lines',jsonb_build_array(jsonb_build_object('lineId','49530000-0000-4000-8000-000000000053',
      'productId','49470000-0000-4000-8000-000000000053','pricingMode','entered_at_sale',
      'quantityThousandths','1000','unitPriceCents','500'))),2))->>'code','sale_recorded',
  'canonical digital sale writer creates the original card-tender source sale');
create temporary table policy_card_cash_auth(result jsonb);
grant insert,select on policy_card_cash_auth to authenticated;
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000003');
select is(public.worker_sale_refund_preview_v1('49410000-0000-4000-8000-000000000001',
  '49450000-0000-4000-8000-000000000053')->>'eligible','true',
  'Worker preview reads the original card-funded sale through the scoped reader');
insert into policy_card_cash_auth select public.sale_refund_authorize(pg_temp.refund_preview_env(57,
  '49460000-0000-4000-8000-000000000059','sale.refund.authorize',
  jsonb_build_object('saleId','49450000-0000-4000-8000-000000000053','expectedRevision',0,
    'lines',jsonb_build_array(jsonb_build_object('sourceType','sale_line','sourceLineId','49530000-0000-4000-8000-000000000053',
      'reverseQuantityThousandths','1000','returnDisposition','digital')),
    'tenderInstruction',jsonb_build_object('cashReversalCents','0','cardReversalCents','500','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),
    'stockEffectAck','none','reasonCode','customer_return'),1,
  '49400000-0000-4000-8000-000000000003','49420000-0000-4000-8000-000000000004'));
select is((select result->>'code' from policy_card_cash_auth),'refund_authorized',
  'policy-authorized Worker can refund a card-funded sale through a cash-only payout leg');
select set_config('test.policy_card_cash_auth_id',(select result->'metadata'->'entity_refs'->0->>'id' from policy_card_cash_auth),true);
reset role;
select is((select card_reversal_cents::text from private.sale_refund_authorizations where id=current_setting('test.policy_card_cash_auth_id')::uuid),'500',
  'authorization preserves the original card tender reversal as a distinct accounting fact');
select is((select count(*)::integer from private.sale_refund_authorization_legs where authorization_id=current_setting('test.policy_card_cash_auth_id')::uuid
  and method='cash' and tender_reversal_cents=500),1,'card-funded refund produces exactly one physical cash payout leg');
select is((select count(*)::integer from private.sale_refund_authorization_legs where authorization_id=current_setting('test.policy_card_cash_auth_id')::uuid
  and method='card'),0,'new refund authorizations never create a card payout leg');

-- The status reader is SECURITY DEFINER. A Worker from another shop must be
-- rejected before the expiry helper can update/lock the requested shop's rows.
insert into private.sale_refund_approval_requests(
  shop_id,id,sale_id,worker_user_id,policy_version,business_date,request_payload,
  payload_fingerprint,requested_cash_cents,escalation_code,state,created_at,
  decided_by,decided_at,expires_at
)
select '49410000-0000-4000-8000-000000000001',
  md5('foreign-reader-expiry-request')::uuid,
  '49450000-0000-4000-8000-000000000052',
  '49400000-0000-4000-8000-000000000003',1,current_date,
  (select request_payload from private.sale_refund_approval_requests
    where id=current_setting('test.policy_worker_request_id')::uuid),
  md5('foreign-reader-expiry-a')||md5('foreign-reader-expiry-b'),100,
  'test_foreign_reader_expiry','approved',clock_timestamp()-interval '25 hours',
  '49400000-0000-4000-8000-000000000001',clock_timestamp()-interval '25 hours'+interval '1 second',
  clock_timestamp()-interval '1 hour';
update public.shop_memberships set revoked_at=clock_timestamp()
  where id='49420000-0000-4000-8000-000000000004';
insert into public.shop_memberships(id,shop_id,user_id,role,revoked_at) values
  ('49420000-0000-4000-8000-000000000005','49410000-0000-4000-8000-000000000002',
   '49400000-0000-4000-8000-000000000003','worker',null);
set local role authenticated;
select pg_temp.refund_preview_act('49400000-0000-4000-8000-000000000003');
select throws_ok($$select public.worker_refund_request_status_v1('49410000-0000-4000-8000-000000000001')$$,
  '42501','not_authorized','Worker from another shop cannot read the target shop request status');
reset role;
select is((select state from private.sale_refund_approval_requests
  where id=md5('foreign-reader-expiry-request')::uuid),'approved',
  'denied cross-shop status read does not expire a request in the target shop');
select is((select count(*)::integer from private.sale_refund_approval_expirations
  where request_id=md5('foreign-reader-expiry-request')::uuid),0,
  'denied cross-shop status read creates no expiry audit side effect');

-- Force all deferred conservation and provenance constraints while the
-- successful refund facts still exist; the enclosing fixture then rolls back.
set constraints all immediate;

select * from finish();
rollback;
