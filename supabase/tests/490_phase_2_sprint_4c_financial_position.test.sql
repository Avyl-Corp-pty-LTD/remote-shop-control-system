begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('99000000-0000-4000-8000-000000000001','authenticated','authenticated','s4c-owner@example.test','',now(),'{}','{}'),
 ('99000000-0000-4000-8000-000000000002','authenticated','authenticated','s4c-worker@example.test','',now(),'{}','{}'),
 ('99000000-0000-4000-8000-000000000003','authenticated','authenticated','s4c-revoked@example.test','',now(),'{}','{}'),
 ('99000000-0000-4000-8000-000000000004','authenticated','authenticated','s4c-other-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('99100000-0000-4000-8000-000000000001','Sprint 4C Shop A'),
 ('99100000-0000-4000-8000-000000000002','Sprint 4C Shop B');
insert into public.shop_memberships(id,shop_id,user_id,role,revoked_at) values
 ('99200000-0000-4000-8000-000000000001','99100000-0000-4000-8000-000000000001','99000000-0000-4000-8000-000000000001','owner',null),
 ('99200000-0000-4000-8000-000000000002','99100000-0000-4000-8000-000000000001','99000000-0000-4000-8000-000000000002','worker',null),
 ('99200000-0000-4000-8000-000000000003','99100000-0000-4000-8000-000000000001','99000000-0000-4000-8000-000000000003','owner',now()),
 ('99200000-0000-4000-8000-000000000004','99100000-0000-4000-8000-000000000002','99000000-0000-4000-8000-000000000004','owner',null);

select ok((select prosecdef and provolatile='s' and proconfig @> array['search_path=""','statement_timeout=10s']::text[]
  and proowner='postgres'::regrole::oid
  from pg_proc where oid='public.owner_financial_position_v1(uuid,date)'::regprocedure),
  'reader is stable, SECURITY DEFINER, empty-search-path, bounded, and postgres-owned');
select ok(has_function_privilege('authenticated','public.owner_financial_position_v1(uuid,date)','EXECUTE')
  and not has_function_privilege('anon','public.owner_financial_position_v1(uuid,date)','EXECUTE')
  and not has_function_privilege('service_role','public.owner_financial_position_v1(uuid,date)','EXECUTE'),
  'only authenticated can execute the Owner reader');
select ok(not has_table_privilege('authenticated','public.cash_movements','SELECT')
  and not has_table_privilege('authenticated','public.credit_obligations','SELECT'),
  'cash and credit raw ledgers remain private to authenticated clients');

set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select is(public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->>'report',
  'owner_financial_position_v1','Owner can read an empty shop');
select is(public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->'cash'->>'recordedReceiptsCents',
  '0','empty recorded receipts are exact zero');
select is(public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->'cash'->'physicalCashOnHandCents',
  'null'::jsonb,'empty shop does not invent physical cash on hand');
select is(public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->'customerReceivables'->>'outstandingCents',
  '0','empty customer receivables are exact zero');
select is(public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->'inventory'->>'carryingValueCents',
  '0','empty stock ledger has exact zero carrying value');
select is(public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->'recordedObligations'->'totalCents',
  'null'::jsonb,'unsupported obligations are not reported as zero');
select is(public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->'completeness'->>'classification',
  'UNAVAILABLE','overall completeness reflects the unavailable obligation category');

-- Canonical cash sale and stock opening exercise accepted writers. The source
-- oracle below reads cash movements directly, independently from the report.
reset role;
insert into public.devices(shop_id,id,first_seen_by) values
 ('99100000-0000-4000-8000-000000000001','99300000-0000-4000-8000-000000000001','99000000-0000-4000-8000-000000000001');
set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('99400000-0000-4000-8000-000000000001','99100000-0000-4000-8000-000000000001')$$,
  'Owner opens session for canonical movement fixture');
select lives_ok($$select public.activate_shop_session('99400000-0000-4000-8000-000000000001')$$,
  'Owner activates canonical movement fixture');
select lives_ok($$select public.create_product('99500000-0000-4000-8000-000000000001','99100000-0000-4000-8000-000000000001',
  'Position fixture product','physical','each','fixed','99600000-0000-4000-8000-000000000001',500)$$,
  'Owner creates a physical sale product');
create function pg_temp.s4c_open_stock(target_operation uuid,target_sequence bigint)
returns jsonb language sql as $f$
  select public.inventory_opening_balance(jsonb_build_object(
    'envelopeVersion',1,'operationId',target_operation,'operationType','inventory.opening_balance','payloadVersion',1,
    'shopId','99100000-0000-4000-8000-000000000001','actorId','99000000-0000-4000-8000-000000000001',
    'deviceId','99300000-0000-4000-8000-000000000001','localSequence',target_sequence,
    'shopSessionId','99400000-0000-4000-8000-000000000001','clientCreatedAt',clock_timestamp(),
    'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
    'payload',jsonb_build_object('openingId','99700000-0000-4000-8000-000000000001',
      'lines',jsonb_build_array(jsonb_build_object('lineId','99800000-0000-4000-8000-000000000001',
        'productId','99500000-0000-4000-8000-000000000001','quantityThousandths','10000')))))
$f$;
revoke all on function pg_temp.s4c_open_stock(uuid,bigint) from public;
grant execute on function pg_temp.s4c_open_stock(uuid,bigint) to authenticated;
select lives_ok($$select pg_temp.s4c_open_stock('99900000-0000-4000-8000-000000000001',1)$$,
  'Owner initializes stock through the accepted inventory writer');
select lives_ok($$select public.create_sale(jsonb_build_object(
  'envelopeVersion',1,'operationId','99900000-0000-4000-8000-000000000002','operationType','sale.create','payloadVersion',2,
  'shopId','99100000-0000-4000-8000-000000000001','actorId','99000000-0000-4000-8000-000000000001',
  'deviceId','99300000-0000-4000-8000-000000000001','localSequence',2,
  'shopSessionId','99400000-0000-4000-8000-000000000001','clientCreatedAt',clock_timestamp(),
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('saleId','99900000-0000-4000-8000-000000000003',
    'payments',jsonb_build_array(jsonb_build_object('paymentId','99900000-0000-4000-8000-000000000004',
      'method','cash','amountCents','500')),
    'lines',jsonb_build_array(jsonb_build_object('lineId','99900000-0000-4000-8000-000000000005',
      'productId','99500000-0000-4000-8000-000000000001','pricingMode','fixed',
      'quantityThousandths','1000','priceId','99600000-0000-4000-8000-000000000001','expectedLineTotalCents','500')))))$$,
  'Owner records a canonical cash sale');
reset role;
-- Rollback-only legacy-opening fixture: this imported source has no live
-- session and therefore is inserted with the accepted guarded import token.
select set_config('avyl.customer_write','trusted:99100000-0000-4000-8000-000000000001:99900000-0000-4000-8000-000000000010',true);
insert into public.customers(shop_id,id,created_by) values
 ('99100000-0000-4000-8000-000000000001','99900000-0000-4000-8000-000000000010','99000000-0000-4000-8000-000000000001');
select set_config('avyl.legacy_credit_write','99100000-0000-4000-8000-000000000001:99900000-0000-4000-8000-000000000010:99900000-0000-4000-8000-000000000011',true);
insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,
  legacy_balance_id,recorded_by,recorded_membership_id)
values ('99900000-0000-4000-8000-000000000011','99100000-0000-4000-8000-000000000001',
  '99900000-0000-4000-8000-000000000010',1,'legacy','legacy_known_date',10000,
  ((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)-90,((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date),'99900000-0000-4000-8000-000000000011',
  '99000000-0000-4000-8000-000000000001','99200000-0000-4000-8000-000000000001');
set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.record_credit_repayment(jsonb_build_object(
  'envelopeVersion',1,'operationId','99900000-0000-4000-8000-000000000012',
  'operationType','credit.repayment.record','payloadVersion',1,
  'shopId','99100000-0000-4000-8000-000000000001','actorId','99000000-0000-4000-8000-000000000001',
  'actorMembershipId','99200000-0000-4000-8000-000000000001',
  'deviceId','99300000-0000-4000-8000-000000000001','localSequence',3,
  'shopSessionId','99400000-0000-4000-8000-000000000001','clientCreatedAt',clock_timestamp(),
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('repaymentId','99900000-0000-4000-8000-000000000013',
    'customerId','99900000-0000-4000-8000-000000000010','method','cash','amountCents','3000')))$$,
  'Owner records a canonical partial cash repayment');
select is((public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='99400000-0000-4000-8000-000000000001'))
  ->'cash'->>'recordedReceiptsCents'),'3500','partial repayment is counted once as a cash receipt');
select is((public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='99400000-0000-4000-8000-000000000001'))
  ->'customerReceivables'->>'outstandingCents'),'7000','partial repayment leaves the expected credit balance');
select lives_ok($$select public.record_credit_repayment(jsonb_build_object(
  'envelopeVersion',1,'operationId','99900000-0000-4000-8000-000000000014',
  'operationType','credit.repayment.record','payloadVersion',1,
  'shopId','99100000-0000-4000-8000-000000000001','actorId','99000000-0000-4000-8000-000000000001',
  'actorMembershipId','99200000-0000-4000-8000-000000000001',
  'deviceId','99300000-0000-4000-8000-000000000001','localSequence',4,
  'shopSessionId','99400000-0000-4000-8000-000000000001','clientCreatedAt',clock_timestamp(),
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('repaymentId','99900000-0000-4000-8000-000000000015',
    'customerId','99900000-0000-4000-8000-000000000010','method','cash','amountCents','7000')))$$,
  'Owner records a canonical full cash repayment');
reset role;
select is((public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='99400000-0000-4000-8000-000000000001'))
  ->'cash'->>'recordedReceiptsCents'),'10500','cash receipts include both repayments exactly once');
select is((public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='99400000-0000-4000-8000-000000000001'))
  ->'customerReceivables'->>'outstandingCents'),'0','full repayment clears the receivable');
select is((public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',
  (select business_date-1 from public.shop_sessions where id='99400000-0000-4000-8000-000000000001'))
  ->'cash'->>'recordedReceiptsCents'),'0','cash event after the selected date is excluded');
select is((public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',
  (select business_date-1 from public.shop_sessions where id='99400000-0000-4000-8000-000000000001'))
  ->'customerReceivables'->'outstandingCents'),'null'::jsonb,
  'historical receivable is withheld when its legacy source was recorded after the selected date');
select is((public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='99400000-0000-4000-8000-000000000001'))
  ->'cash'->>'recordedReceiptsCents'),
  (select sum(m.amount_cents)::text from public.cash_movements m
    join public.shop_sessions s on s.shop_id=m.shop_id and s.id=m.shop_session_id
    where m.shop_id='99100000-0000-4000-8000-000000000001' and m.direction='in'),
  'reader receipt agrees with independent cash-movement source oracle');
select is((public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='99400000-0000-4000-8000-000000000001'))
  ->'cash'->>'physicalCashOnHandCents'),null,'cash sale does not substitute for a physical count');
select is((public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',
  (select business_date from public.shop_sessions where id='99400000-0000-4000-8000-000000000001'))
  ->'inventory'->>'classification'),'UNAVAILABLE','pre-activation inventory cost remains unavailable');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)+1)$$,
  '22023','invalid_as_of_date','future dates are rejected');
select throws_ok($$select public.owner_financial_position_v1('99100000-0000-4000-8000-000000000002',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))$$,
  '42501','not_authorized','cross-shop owner is denied');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select throws_ok($$select public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))$$,
  '42501','not_authorized','Worker is denied');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000003',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select throws_ok($$select public.owner_financial_position_v1('99100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))$$,
  '42501','not_authorized','revoked Owner is denied');

select * from finish();
rollback;
