begin;
select no_plan();

select is((select count(*)::integer from public.operation_types where code='owner.expense.record_off_session'
  and min_payload_version=1 and max_payload_version=1),1,'off-session expense has a registered canonical operation type');
select ok(not private.offline_operation_eligible('owner.expense.record_off_session',1,'{}'::jsonb),
  'off-session Owner expenses are not offline eligible');
select ok(rcss_resolution.resolution_boundary_intact() and rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid),
  'C1-C7 operation graph and writer membership shape remain pinned');
select lives_ok($$select private.assert_sprint13_3_capabilities()$$,'C1-C7 capability assertions pass after the guarded static repin');
select lives_ok($$select private.assert_sprint13_2a_capabilities()$$,'CK19 capability assertions remain intact');
select ok(has_function_privilege('authenticated','public.owner_record_off_session_expense_v1(jsonb)','execute')
  and not has_function_privilege('anon','public.owner_record_off_session_expense_v1(jsonb)','execute')
  and not has_function_privilege('service_role','public.owner_record_off_session_expense_v1(jsonb)','execute'),
  'off-session writer is authenticated-only');
select ok(not has_table_privilege('authenticated','public.expenses','select'),
  'expense source table remains private');
select ok((select attnotnull from pg_attribute where attrelid='public.expenses'::regclass and attname='business_date' and not attisdropped),
  'trusted accounting business date is not null');
select ok((select pg_get_triggerdef(t.oid) like '%guard_cash_fact_insert%' from pg_trigger t
  where t.tgrelid='public.expenses'::regclass and t.tgname='expenses_guard'),
  'expense business-date provenance remains trigger-owned');
select ok((select pg_get_constraintdef(oid) like '%owner.expense.record_off_session%'
    and pg_get_constraintdef(oid) like '%sale.create%' from pg_constraint
    where conrelid='public.operations'::regclass and conname='operations_session_binding_check'),
  'session-null constraint is restricted to the new expense type and the established reservation lifecycle');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('99000000-0000-4000-8000-000000000001','authenticated','authenticated','s3c-owner@example.test','',now(),'{}','{}'),
 ('99000000-0000-4000-8000-000000000002','authenticated','authenticated','s3c-worker@example.test','',now(),'{}','{}'),
 ('99000000-0000-4000-8000-000000000003','authenticated','authenticated','s3c-cross-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('99100000-0000-4000-8000-000000000001','Sprint 3C Shop A'),
 ('99100000-0000-4000-8000-000000000002','Sprint 3C Shop B');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('99200000-0000-4000-8000-000000000001','99100000-0000-4000-8000-000000000001','99000000-0000-4000-8000-000000000001','owner'),
 ('99200000-0000-4000-8000-000000000002','99100000-0000-4000-8000-000000000001','99000000-0000-4000-8000-000000000002','worker'),
 ('99200000-0000-4000-8000-000000000003','99100000-0000-4000-8000-000000000002','99000000-0000-4000-8000-000000000003','owner');

create function pg_temp.uid(prefix text,n integer) returns uuid language sql immutable as
$$ select (prefix||'-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
revoke all on function pg_temp.uid(text,integer) from public;
grant execute on function pg_temp.uid(text,integer) to authenticated;
create function pg_temp.off_env(op uuid,actor uuid,seq bigint,amount text,source text default 'non_till',description text default 'Utility bill')
returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','owner.expense.record_off_session',
   'payloadVersion',1,'shopId','99100000-0000-4000-8000-000000000001','actorId',actor,
   'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='99100000-0000-4000-8000-000000000001'
     and m.user_id=actor and m.revoked_at is null),
   'deviceId',pg_temp.uid('99300000',case when actor='99000000-0000-4000-8000-000000000002' then 2 else 1 end),
   'localSequence',seq,'shopSessionId',null,'clientCreatedAt',clock_timestamp()-interval '1 day',
   'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
   'payload',jsonb_build_object('expenseId',pg_temp.uid('99400000',seq::integer),'categoryCode','utilities',
     'description',description,'amountCents',amount,'paymentSource',source))
$$;
revoke all on function pg_temp.off_env(uuid,uuid,bigint,text,text,text) from public;
grant execute on function pg_temp.off_env(uuid,uuid,bigint,text,text,text) to authenticated;

select is((private.parse_operation_envelope(pg_temp.off_env(pg_temp.uid('99500000',80),
  '99000000-0000-4000-8000-000000000001',80,'1'))->'session_id'),'null'::jsonb,
  'new off-session operation parses a JSON null session');
select throws_ok($$select private.parse_operation_envelope(pg_temp.off_env(pg_temp.uid('99500000',81),
  '99000000-0000-4000-8000-000000000001',81,'1')-'shopSessionId')$$,
  '22023','invalid_envelope','off-session Owner operation requires explicit JSON null session');
select is((private.parse_operation_envelope(jsonb_set(jsonb_set(pg_temp.off_env(pg_temp.uid('99500000',82),
  '99000000-0000-4000-8000-000000000001',82,'1'),'{operationType}','"sale.create"')
  ||jsonb_build_object('payloadVersion',3),'{shopSessionId}','"99600000-0000-4000-8000-000000000001"'))->'session_id'),
  to_jsonb('99600000-0000-4000-8000-000000000001'::uuid),
  'sale.create V3 retains its required session-bound envelope path');
select throws_ok($$select private.parse_operation_envelope(jsonb_set(jsonb_set(pg_temp.off_env(pg_temp.uid('99500000',86),
  '99000000-0000-4000-8000-000000000001',86,'1'),'{operationType}','"sale.create"')
  ||jsonb_build_object('payloadVersion',3),'{shopSessionId}','null'))$$,
  '22023','invalid_envelope','sale.create V3 rejects a JSON null session at parsing');
select throws_ok($$select private.parse_operation_envelope((jsonb_set(pg_temp.off_env(pg_temp.uid('99500000',87),
  '99000000-0000-4000-8000-000000000001',87,'1'),'{operationType}','"sale.create"')
  ||jsonb_build_object('payloadVersion',3))-'shopSessionId')$$,
  '22023','invalid_envelope','sale.create V3 rejects an omitted session at parsing');
select throws_ok($$select private.parse_operation_envelope(jsonb_set(pg_temp.off_env(pg_temp.uid('99500000',83),
  '99000000-0000-4000-8000-000000000001',83,'1'),'{shopSessionId}','"00000000-0000-0000-8000-000000000001"'))$$,
  '22023','invalid_envelope','session UUID with formerly rejected version bits stays rejected');
select throws_ok($$select private.parse_operation_envelope(jsonb_set(pg_temp.off_env(pg_temp.uid('99500000',84),
  '99000000-0000-4000-8000-000000000001',84,'1'),'{shopSessionId}','"00000000-0000-4000-0000-000000000001"'))$$,
  '22023','invalid_envelope','session UUID with formerly rejected variant bits stays rejected');
select throws_ok($$select private.parse_operation_envelope(jsonb_set(
  pg_temp.off_env(pg_temp.uid('99500000',85),'99000000-0000-4000-8000-000000000001',85,'1')
    -'shopSessionId','{operationType}','"expense.record"') || jsonb_build_object('payloadVersion',2))$$,
  '22023','invalid_envelope','session-bound expense cannot omit its session UUID');

set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_record_off_session_expense_v1(pg_temp.off_env(pg_temp.uid('99500000',90),'99000000-0000-4000-8000-000000000001',90,'1250','till_cash'))$$,
  '22023','invalid_payload','off-session till cash is rejected');
select throws_ok($$select public.owner_record_off_session_expense_v1(jsonb_set(pg_temp.off_env(pg_temp.uid('99500000',91),
  '99000000-0000-4000-8000-000000000001',91,'1250'),'{payload,purchaseId}','"99600000-0000-4000-8000-000000000001"'))$$,
  '22023','invalid_payload','off-session expense cannot carry a purchase payment reference');
select throws_ok($$select public.expense_record(jsonb_set(pg_temp.off_env(pg_temp.uid('99500000',92),
  '99000000-0000-4000-8000-000000000001',92,'1250'),'{operationType}','"expense.record"'))$$,
  '22023','invalid_envelope','other operation types remain session-bound');
create temporary table s3c_first as select public.owner_record_off_session_expense_v1(
  pg_temp.off_env(pg_temp.uid('99500000',1),'99000000-0000-4000-8000-000000000001',1,'1250')) result;
grant select on s3c_first to authenticated,anon,service_role;
select is((select result->>'state' from s3c_first),'accepted','active same-shop Owner records without an open session');
select is((select result->'sessionId' from s3c_first),'null'::jsonb,'accepted result has a null session id');
select is((select result->>'provenance' from s3c_first),'OFF_SESSION_OWNER','accepted result labels off-session provenance');
select is((select result->>'businessDate' from s3c_first),((select ((result->>'recordedAt')::timestamptz
  at time zone 'Africa/Johannesburg')::date::text from s3c_first)),'stored business date is the Johannesburg date of server recording time');
create temporary table s3c_second as select public.owner_record_off_session_expense_v1(
  pg_temp.off_env(pg_temp.uid('99500000',2),'99000000-0000-4000-8000-000000000001',2,'2500','non_till','Second bill')) result;
grant select on s3c_second to authenticated,anon,service_role;
select is((select result->>'state' from s3c_second),'accepted','second independent off-session expense is accepted');
select is((select result->>'replayed' from (select public.owner_record_off_session_expense_v1(
  pg_temp.off_env(pg_temp.uid('99500000',1),'99000000-0000-4000-8000-000000000001',1,'1250')) result) r),'true','exact replay returns the original accepted operation');
select is((select result->>'payloadHash' from (select public.owner_record_off_session_expense_v1(
  pg_temp.off_env(pg_temp.uid('99500000',1),'99000000-0000-4000-8000-000000000001',1,'1250')) result) r),
  (select result->>'payloadHash' from s3c_first),'exact replay preserves the accepted semantic payload hash');
select is((public.owner_record_off_session_expense_v1(jsonb_set(pg_temp.off_env(pg_temp.uid('99500000',1),
  '99000000-0000-4000-8000-000000000001',1,'1250'),'{payload,description}','"Changed bill"'))->>'kind'),
  'conflict','changed payload with reused operation ID conflicts');
reset role;
select is((select count(*)::integer from public.expenses e join public.operations o
  on o.shop_id=e.shop_id and o.operation_id=e.operation_id and o.actor_user_id=e.actor_user_id
  where e.id=pg_temp.uid('99400000',1) and e.shop_session_id is null and e.payment_source='non_till'
    and e.amount_cents=1250 and o.operation_type='owner.expense.record_off_session'
    and o.actor_user_id='99000000-0000-4000-8000-000000000001' and o.shop_session_id is null and o.state='accepted'),
  1,'one exact-cent expense is linked to the accepted owner operation and actor');
select is((select count(*)::integer from public.expenses where operation_id=pg_temp.uid('99500000',1)),1,
  'accepted operation creates exactly one expense');
select is((select count(*)::integer from public.cash_movements where operation_id=pg_temp.uid('99500000',1)),0,
  'off-session expense creates no till cash movement');
select is((select count(*)::integer from public.inventory_movements where operation_id=pg_temp.uid('99500000',1)),0,
  'off-session expense creates no stock movement');
select is((select count(*)::integer from public.credit_obligations where operation_id=pg_temp.uid('99500000',1)),0,
  'off-session expense creates no credit obligation');
select is((select count(*)::integer from public.sale_payments where operation_id=pg_temp.uid('99500000',1)),0,
  'off-session expense creates no credit or sale payment adjustment');
select is((select count(*)::integer from public.credit_repayments where operation_id=pg_temp.uid('99500000',1)),0,
  'off-session expense creates no credit repayment');
select is((select count(*)::integer from public.credit_repayment_allocations a join public.credit_repayments r
  on r.shop_id=a.shop_id and r.id=a.repayment_id where r.operation_id=pg_temp.uid('99500000',1)),0,
  'off-session expense creates no credit repayment allocations');
select is((select count(*)::integer from public.cash_movements where operation_id=pg_temp.uid('99500000',2)),0,
  'second off-session expense also creates no till movement');
select lives_ok($$select private.assert_operation_commit('99100000-0000-4000-8000-000000000001','99500000-0000-4000-8000-000000000001')$$,
  'canonical operation conservation accepts only the approved null-session expense');
select lives_ok($$select private.assert_cash_operation('99100000-0000-4000-8000-000000000001','99500000-0000-4000-8000-000000000001')$$,
  'cash conservation confirms one expense and zero cash movements');
select throws_ok($$update public.expenses set description='Changed after acceptance' where id='99400000-0000-4000-8000-000000000001'$$,
  '23514',null,'accepted expense facts remain immutable');
select throws_ok($$update public.expenses set business_date=business_date+1 where id='99400000-0000-4000-8000-000000000001'$$,
  '23514',null,'server-assigned accounting date remains immutable');

set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is(public.owner_expense_register_v1('99100000-0000-4000-8000-000000000001',
  (select (result->>'businessDate')::date from s3c_first),
  (select (result->>'businessDate')::date+1 from s3c_first),null,'non_till',10)->>'contractVersion',
  '1','legacy V1 register keeps its accepted contract version');
select is(jsonb_array_length(public.owner_expense_register_v1('99100000-0000-4000-8000-000000000001',
  (select (result->>'businessDate')::date from s3c_first),
  (select (result->>'businessDate')::date+1 from s3c_first),null,'non_till',10)->'items'),
  0,'legacy V1 continues to expose only session-bound expense rows');
select ok((public.owner_expense_register_v2('99100000-0000-4000-8000-000000000001',
  (select (result->>'businessDate')::date from s3c_first),
  (select (result->>'businessDate')::date+1 from s3c_first),null,'non_till',1)->>'hasMore')='true',
  'version 2 Owner expense register keyset paging continues with more off-session rows');
select is((public.owner_expense_register_v2('99100000-0000-4000-8000-000000000001',
  (select (result->>'businessDate')::date from s3c_first),
  (select (result->>'businessDate')::date+1 from s3c_first),null,'non_till',1)->'items'->0->>'sessionId'),
  null::text,'version 2 Owner expense register includes off-session row without a fabricated session');
select is((public.owner_expense_register_v2('99100000-0000-4000-8000-000000000001',
  (select (result->>'businessDate')::date from s3c_first),
  (select (result->>'businessDate')::date+1 from s3c_first),null,'non_till',1)->'items'->0->>'provenance'),
  'OFF_SESSION_OWNER','version 2 Owner expense register exposes explicit off-session provenance');
select is((public.owner_expense_register_v2('99100000-0000-4000-8000-000000000001',
  (select (result->>'businessDate')::date from s3c_first),
  (select (result->>'businessDate')::date+1 from s3c_first),null,'non_till',1,
  public.owner_expense_register_v2('99100000-0000-4000-8000-000000000001',
    (select (result->>'businessDate')::date from s3c_first),
    (select (result->>'businessDate')::date+1 from s3c_first),null,'non_till',1)->'nextCursor')->'items'->0->>'expenseId'),
  '99400000-0000-4000-8000-000000000001','next V2 register page follows the stable recordedAt and expenseId cursor');
select is(public.owner_report_cash_v3('99100000-0000-4000-8000-000000000001','DAY',
  (select (result->>'businessDate')::date from s3c_first))->'financialActivity'->>'status',
  'NO_SESSIONS','period report distinguishes session absence from absence of financial activity');
select is(public.owner_report_cash_v3('99100000-0000-4000-8000-000000000001','DAY',
  (select (result->>'businessDate')::date from s3c_first))->'financialActivity'->>'offSessionOperatingExpenseCents',
  '3750','period report includes off-session Opex by stored accounting date');
select is(jsonb_array_length(public.owner_report_cash_v3('99100000-0000-4000-8000-000000000001','DAY',
  (select (result->>'businessDate')::date from s3c_first))->'period'->'sessions'),0,
  'period report keeps the actual session list empty');

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_record_off_session_expense_v1(pg_temp.off_env(pg_temp.uid('99500000',2),'99000000-0000-4000-8000-000000000002',2,'1'))$$,
  '42501','not_authorized','Worker cannot submit an off-session expense');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000003',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000003","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_record_off_session_expense_v1(jsonb_set(pg_temp.off_env(pg_temp.uid('99500000',3),
  '99000000-0000-4000-8000-000000000003',3,'1'),'{actorMembershipId}','"99200000-0000-4000-8000-000000000003"'))$$,
  '42501','not_authorized','cross-shop Owner cannot submit for another shop');
select is(public.owner_report_cash_v3('99100000-0000-4000-8000-000000000002','DAY',current_date)->'financialActivity'->>'status',
  'NO_FINANCIAL_ACTIVITY','period with no sessions and no expenses is distinct from the no-session expense period');
reset role;
set local role anon;
select throws_ok($$select public.owner_record_off_session_expense_v1(pg_temp.off_env(pg_temp.uid('99500000',4),'99000000-0000-4000-8000-000000000001',4,'1'))$$,
  '42501',null,'anonymous caller is denied');
reset role;

update public.shop_memberships set revoked_at=clock_timestamp()
  where id='99200000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_record_off_session_expense_v1(pg_temp.off_env(pg_temp.uid('99500000',1),
  '99000000-0000-4000-8000-000000000001',1,'1250'))$$,
  '42501','not_authorized','revoked Owner cannot replay an accepted off-session expense');
select throws_ok($$select public.expense_record(pg_temp.off_env(pg_temp.uid('99500000',1),
  '99000000-0000-4000-8000-000000000001',1,'1250'))$$,
  '42501','not_authorized','canonical writer also denies replay by a revoked Owner');
reset role;
set local role service_role;
select throws_ok($$select public.owner_record_off_session_expense_v1(pg_temp.off_env(pg_temp.uid('99500000',5),'99000000-0000-4000-8000-000000000001',5,'1'))$$,
  '42501',null,'service role is denied');
reset role;

select is(((timestamptz '2026-11-01 21:59:59+00' at time zone 'Africa/Johannesburg')::date)::text,'2026-11-01',
  'UTC timestamp before Johannesburg local midnight stays on the prior accounting date');
select is(((timestamptz '2026-11-01 22:00:00+00' at time zone 'Africa/Johannesburg')::date)::text,'2026-11-02',
  'UTC rollover at Johannesburg midnight advances the accounting date');
select is(((timestamptz '2026-11-01 22:00:00+00' at time zone 'UTC')::date)::text,'2026-11-01',
  'server UTC recording date remains distinct from Johannesburg business date');

select * from finish();
rollback;
