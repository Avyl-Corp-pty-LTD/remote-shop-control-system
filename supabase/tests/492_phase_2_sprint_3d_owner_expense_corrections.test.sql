begin;
select plan(78);

select is((select count(*)::integer from public.operation_types where code='owner.expense.correct' and min_payload_version=1 and max_payload_version=1),1,'correction is a registered canonical operation');
select ok(not private.offline_operation_eligible('owner.expense.correct',1,'{}'::jsonb),'correction operations cannot be queued offline');
select ok(has_function_privilege('authenticated','public.owner_correct_expense_v1(jsonb)','execute')
  and not has_function_privilege('anon','public.owner_correct_expense_v1(jsonb)','execute')
  and not has_function_privilege('service_role','public.owner_correct_expense_v1(jsonb)','execute'),
  'correction writer is authenticated-only');
select ok(not has_table_privilege('authenticated','public.owner_expense_corrections','select'),'correction facts are not directly readable');
select ok((select pg_get_triggerdef(t.oid) like '%guard_owner_expense_correction_insert%' from pg_trigger t
  where t.tgrelid='public.owner_expense_corrections'::regclass and t.tgname='owner_expense_corrections_guard'),
  'correction facts have an immutable trusted-insert guard');
select ok((select pg_get_constraintdef(oid) like '%owner.expense.correct%' from pg_constraint
  where conrelid='public.operations'::regclass and conname='operations_session_binding_check'),
  'sessionless operation allowance names only the explicit Owner correction type');
select lives_ok($$select private.assert_sprint13_3_capabilities()$$,'C1-C7 and capability checks pass after guarded repins');
select lives_ok($$select private.assert_sprint13_2a_capabilities()$$,'CK19 semantics remain intact');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('99000000-0000-4000-8000-000000000011','authenticated','authenticated','s3d-owner@example.test','',now(),'{}','{}'),
 ('99000000-0000-4000-8000-000000000012','authenticated','authenticated','s3d-worker@example.test','',now(),'{}','{}'),
 ('99000000-0000-4000-8000-000000000013','authenticated','authenticated','s3d-cross-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('99100000-0000-4000-8000-000000000011','Sprint 3D Shop A'),
 ('99100000-0000-4000-8000-000000000012','Sprint 3D Shop B');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('99200000-0000-4000-8000-000000000011','99100000-0000-4000-8000-000000000011','99000000-0000-4000-8000-000000000011','owner'),
 ('99200000-0000-4000-8000-000000000012','99100000-0000-4000-8000-000000000011','99000000-0000-4000-8000-000000000012','worker'),
 ('99200000-0000-4000-8000-000000000013','99100000-0000-4000-8000-000000000012','99000000-0000-4000-8000-000000000013','owner');

create function pg_temp.uid(prefix text,n integer) returns uuid language sql immutable as
$$ select (prefix||'-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
revoke all on function pg_temp.uid(text,integer) from public;
grant execute on function pg_temp.uid(text,integer) to authenticated;
create function pg_temp.source_env(n integer,amount text,category text default 'utilities') returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('99500000',n),'operationType','owner.expense.record_off_session',
  'payloadVersion',1,'shopId','99100000-0000-4000-8000-000000000011','actorId','99000000-0000-4000-8000-000000000011',
  'actorMembershipId','99200000-0000-4000-8000-000000000011','deviceId',pg_temp.uid('99300000',1),'localSequence',n,
  'shopSessionId',null,'clientCreatedAt',clock_timestamp(),'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('expenseId',pg_temp.uid('99400000',n),'categoryCode',category,
    'description','Expense fixture '||n,'amountCents',amount,'paymentSource','non_till'))
$$;
create function pg_temp.correction_env(n integer,expense_id uuid,kind text,reason text,amount text default null,category text default null)
returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('99600000',n),'operationType','owner.expense.correct',
  'payloadVersion',1,'shopId','99100000-0000-4000-8000-000000000011','actorId','99000000-0000-4000-8000-000000000011',
  'actorMembershipId','99200000-0000-4000-8000-000000000011','deviceId',pg_temp.uid('99300000',1),'localSequence',100+n,
  'shopSessionId',null,'clientCreatedAt',clock_timestamp(),'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_strip_nulls(jsonb_build_object('originalExpenseId',expense_id,'correctionType',kind,'reason',reason,
    'correctedAmountCents',amount,'correctedCategoryCode',category)))
$$;
create function pg_temp.session_expense_env(op uuid,seq bigint,target_session uuid,amount text,source text default 'non_till',expense_id uuid default '99400000-0000-4000-8000-000000000020')
returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','expense.record','payloadVersion',1,
  'shopId','99100000-0000-4000-8000-000000000012','actorId','99000000-0000-4000-8000-000000000013',
  'actorMembershipId','99200000-0000-4000-8000-000000000013','deviceId','99300000-0000-4000-8000-000000000013',
  'localSequence',seq,'shopSessionId',target_session,'clientCreatedAt',clock_timestamp(),
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('expenseId',expense_id,
    'categoryCode','utilities','description','Closed-session expense fixture','amountCents',amount,'paymentSource',source))
$$;
create function pg_temp.session_cash_env(op uuid,seq bigint,target_session uuid,count_id uuid,counted text)
returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','cash.count','payloadVersion',1,
  'shopId','99100000-0000-4000-8000-000000000012','actorId','99000000-0000-4000-8000-000000000013',
  'actorMembershipId','99200000-0000-4000-8000-000000000013','deviceId','99300000-0000-4000-8000-000000000013',
  'localSequence',seq,'shopSessionId',target_session,'clientCreatedAt',clock_timestamp(),
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('countId',count_id,'countedCents',counted))
$$;
create function pg_temp.session_correction_env(op uuid,seq bigint,expense_id uuid)
returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','owner.expense.correct','payloadVersion',1,
  'shopId','99100000-0000-4000-8000-000000000012','actorId','99000000-0000-4000-8000-000000000013',
  'actorMembershipId','99200000-0000-4000-8000-000000000013','deviceId','99300000-0000-4000-8000-000000000013',
  'localSequence',seq,'shopSessionId',null,'clientCreatedAt',clock_timestamp(),
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('originalExpenseId',expense_id,'correctionType','erroneous_reversal',
    'reason','Bookkeeping correction after session close'))
$$;
revoke all on function pg_temp.source_env(integer,text,text),pg_temp.correction_env(integer,uuid,text,text,text,text) from public;
revoke all on function pg_temp.session_expense_env(uuid,bigint,uuid,text,text,uuid),pg_temp.session_cash_env(uuid,bigint,uuid,uuid,text),
  pg_temp.session_correction_env(uuid,bigint,uuid) from public;
grant execute on function pg_temp.source_env(integer,text,text),pg_temp.correction_env(integer,uuid,text,text,text,text),
  pg_temp.session_expense_env(uuid,bigint,uuid,text,text,uuid),pg_temp.session_cash_env(uuid,bigint,uuid,uuid,text),
  pg_temp.session_correction_env(uuid,bigint,uuid) to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000011',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000011","role":"authenticated","aud":"authenticated"}',true);
create temporary table s3d_sources as
select n,public.owner_record_off_session_expense_v1(pg_temp.source_env(n,amount,category)) result
from (values (1,'1000','utilities'),(2,'1200','supplies'),(3,'1500','rent'),(4,'500','bank_charges'),(5,'100','other'),(6,'700','utilities'),(7,'1000','utilities')) v(n,amount,category);
grant select on s3d_sources to authenticated,anon,service_role;
select is((select count(*)::integer from s3d_sources where result->>'state'='accepted'),7,'seven eligible originals accepted for four cases and amount correction cases');

create temporary table s3d_results as
select * from (values
 (1,pg_temp.correction_env(1,pg_temp.uid('99400000',1),'erroneous_reversal','Recorded in error')),
 (2,pg_temp.correction_env(2,pg_temp.uid('99400000',2),'duplicate_reversal','Duplicate of receipt')),
 (3,pg_temp.correction_env(3,pg_temp.uid('99400000',3),'category_correction','Category was selected incorrectly',null,'communications')),
 (4,pg_temp.correction_env(4,pg_temp.uid('99400000',4),'amount_correction','Corrected invoice amount','750')),
 (5,pg_temp.correction_env(5,pg_temp.uid('99400000',5),'amount_correction','Understated invoice amount','9223372036854775807')),
 (6,pg_temp.correction_env(6,pg_temp.uid('99400000',7),'amount_correction','Invoice was overstated','400'))
) v(n,envelope);
create temporary table s3d_outcomes as
select n,public.owner_correct_expense_v1(envelope) result from s3d_results;
grant select on s3d_outcomes,s3d_results to authenticated,anon,service_role;
select is((select count(*)::integer from s3d_outcomes where result->>'state'='accepted'),6,'four correction cases, amount increase, and amount decrease are accepted');
reset role;
-- Anchor the cash report from persisted correction facts. Deriving the period
-- from a paginated reader response made this regression sensitive to reader
-- ordering and whether every correction happened to appear on the current page.
create temporary table s3d_correction_period as
select min(correction_accounting_date) anchor_date
from public.owner_expense_corrections
where shop_id='99100000-0000-4000-8000-000000000011';
grant select on s3d_correction_period to authenticated;
select is((select count(*)::integer from public.owner_expense_corrections
  where shop_id='99100000-0000-4000-8000-000000000011'
    and correction_accounting_date=(select anchor_date from s3d_correction_period)),6,
  'cash-report fixture anchor is selected from all six persisted correction dates');
select is((select count(*)::integer from public.owner_expense_corrections where shop_id='99100000-0000-4000-8000-000000000011'),6,'one immutable correction fact is written per corrected source');
select is((select sum(amount_cents)::bigint from public.expenses where shop_id='99100000-0000-4000-8000-000000000011'),6000::bigint,'corrections preserve every original gross expense fact');
select is((select count(*)::integer from public.expenses where shop_id='99100000-0000-4000-8000-000000000011'
  and (business_date is null or category_code not in ('utilities','supplies','rent','bank_charges','other'))),0,'original dates and categories remain intact');
select is((select amount_cents from public.expenses where id=pg_temp.uid('99400000',7)),1000::bigint,'the decreased amount correction preserves the original 1000-cent expense');
select is((select amount_delta_cents from public.owner_expense_corrections where original_expense_id=pg_temp.uid('99400000',1)),-1000::bigint,'full reversal has exact negative source delta');
select is((select amount_delta_cents from public.owner_expense_corrections where original_expense_id=pg_temp.uid('99400000',2)),-1200::bigint,'duplicate reversal is separate and has exact negative source delta');
select is((select amount_delta_cents from public.owner_expense_corrections where original_expense_id=pg_temp.uid('99400000',3)),0::bigint,'category correction preserves total expense amount');
select is((select amount_delta_cents from public.owner_expense_corrections where original_expense_id=pg_temp.uid('99400000',4)),250::bigint,'amount correction supports a positive exact-cent delta');
select is((select amount_delta_cents from public.owner_expense_corrections where original_expense_id=pg_temp.uid('99400000',5)),9223372036854775707::bigint,'amount correction safely stores a large positive bigint delta');
select is((select corrected_amount_cents from public.owner_expense_corrections where original_expense_id=pg_temp.uid('99400000',5)),9223372036854775807::bigint,'corrected amount accepts the exact positive bigint maximum');
select is((select amount_delta_cents from public.owner_expense_corrections where original_expense_id=pg_temp.uid('99400000',7)),-600::bigint,'1000-to-400-cent amount correction has the exact -600-cent delta');
select is((select corrected_amount_cents from public.owner_expense_corrections where original_expense_id=pg_temp.uid('99400000',7)),400::bigint,'amount decrease stores the approved 400-cent effective amount');
select is((select sum(amount_delta_cents)::bigint from public.owner_expense_corrections
  where shop_id='99100000-0000-4000-8000-000000000011'),9223372036854773157::bigint,'signed correction deltas conserve the exact aggregate net effect');

set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000011',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000011","role":"authenticated","aud":"authenticated"}',true);
select is((public.owner_correct_expense_v1((select envelope from s3d_results where n=4))->>'replayed'),'true','exact replay returns the original accepted result');
select is((public.owner_correct_expense_v1(jsonb_set((select envelope from s3d_results where n=4),'{payload,reason}','"Changed reason"'))->>'kind'),'conflict','changed payload under the same operation id conflicts');
reset role;
select is((select count(*)::integer from public.owner_expense_corrections where original_expense_id=pg_temp.uid('99400000',4)),1,'replay and changed-payload conflict cannot duplicate correction facts');
select is(public.owner_correct_expense_v1(pg_temp.correction_env(10,pg_temp.uid('99400000',6),'amount_correction','No-op correction','700'))->>'code',
  'correction_has_no_effect','an amount correction equal to the immutable original is denied as a no-op');
select is((select count(*)::integer from public.owner_expense_corrections where original_expense_id=pg_temp.uid('99400000',6)),0,
  'no-op denial writes no correction fact');
select is((select count(*)::integer from public.expenses where operation_id in (select (envelope->>'operationId')::uuid from s3d_results)),0,'correction operations do not write expense facts or purchase-payment facts');
select is((select count(*)::integer from public.cash_movements where operation_id in (select (envelope->>'operationId')::uuid from s3d_results)),0,'correction operations create zero cash movements');
select is((select count(*)::integer from public.inventory_movements where operation_id in (select (envelope->>'operationId')::uuid from s3d_results)),0,'correction operations create zero stock movements');
select is((select count(*)::integer from public.credit_repayments where operation_id in (select (envelope->>'operationId')::uuid from s3d_results)),0,'correction operations create zero credit repayments');
select is((select count(*)::integer from public.credit_obligations where operation_id in (select (envelope->>'operationId')::uuid from s3d_results)),0,'correction operations create zero credit adjustments');

set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000011',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000011","role":"authenticated","aud":"authenticated"}',true);
select is(public.owner_correct_expense_v1(pg_temp.correction_env(11,'99400000-0000-4000-8000-000000000001','amount_correction','Over correction','1'))->>'code',
  'expense_already_corrected','database uniqueness prevents a second accepted correction for one source');

select is(public.owner_expense_register_v1('99100000-0000-4000-8000-000000000011',null,null,null,null,10)->>'contractVersion','1','V1 reader contract stays unchanged');
select is(public.owner_expense_register_v2('99100000-0000-4000-8000-000000000011',null,null,null,null,10)->>'contractVersion','2','V2 reader contract stays unchanged');
select is(public.owner_expense_register_v3('99100000-0000-4000-8000-000000000011',null,null,null,null,10)->>'contractVersion','3','V3 reader discloses correction data additively');
select is((select item->>'effectiveAmountCents' from jsonb_array_elements(public.owner_expense_register_v3('99100000-0000-4000-8000-000000000011',null,null,null,null,10)->'items') item
  where item->>'expenseId'=pg_temp.uid('99400000',5)::text),'9223372036854775807','V3 exposes the current effective amount separately from the original');
select is((select item->>'effectiveAmountCents' from jsonb_array_elements(public.owner_expense_register_v3('99100000-0000-4000-8000-000000000011',null,null,null,null,10)->'items') item
  where item->>'expenseId'=pg_temp.uid('99400000',7)::text),'400','V3 exposes 400 cents as the effective amount after decrease');
select is(public.owner_report_cash_v4('99100000-0000-4000-8000-000000000011','MONTH',
  (select anchor_date from s3d_correction_period))->'financialActivity'
  ->'expenseCorrectionActivity'->>'correctionCount','6','V4 attributes corrections to the correction period');
select is(public.owner_report_cash_v4('99100000-0000-4000-8000-000000000011','MONTH',
  (select anchor_date from s3d_correction_period))->'financialActivity'
  ->'expenseCorrectionActivity'->>'periodAdjustmentCents','9223372036854773157','V4 applies signed period delta including the amount decrease without double-counting source amounts');
select is(public.owner_report_cash_v4('99100000-0000-4000-8000-000000000011','MONTH',
  (select anchor_date from s3d_correction_period))->'financialActivity'->>'status','AVAILABLE','correction-only activity selected in-period is AVAILABLE even when no shop sessions exist');
select is(public.owner_report_cash_v4('99100000-0000-4000-8000-000000000011','MONTH',
  (select anchor_date from s3d_correction_period))->'financialActivity'->'expenseCorrectionActivity'->>'originalGrossExpenseCents','6000',
  'V4 separately reports original gross expense facts');
create temporary table s4b_expense_report on commit drop as
select public.owner_financial_performance_v1('99100000-0000-4000-8000-000000000011',
  (select anchor_date from s3d_correction_period),(select anchor_date+1 from s3d_correction_period)) value;
select is((select (value->'period'->>'sessionCount')::integer from s4b_expense_report),0,
  'Sprint 4B expense period has no sessions');
select is((select value->'operatingExpenses'->>'originalCents' from s4b_expense_report),'6000',
  'Sprint 4B includes eligible off-session originals without any session rows');
select is((select value->'operatingExpenses'->>'correctionDeltaCents' from s4b_expense_report),'9223372036854773157',
  'Sprint 4B applies the accepted append-only correction delta once on its accounting date');
select is((select value->'operatingExpenses'->>'totalCents' from s4b_expense_report),'9223372036854779157',
  'Sprint 4B total equals independent original plus correction amounts');
select is((select value->'operatingExpenses'->>'correctionReconciliation' from s4b_expense_report),'PASS',
  'expense correction provenance reconciles');
select is((select value->'operatingExpenses'->>'availability' from s4b_expense_report),'AVAILABLE',
  'eligible no-session operating expenses remain available');
create temporary table s4b_expense_two_dates on commit drop as
select public.owner_financial_performance_v1('99100000-0000-4000-8000-000000000011',
  (select anchor_date-1 from s3d_correction_period),(select anchor_date+1 from s3d_correction_period)) value;
create temporary table s4b_expense_zero_date on commit drop as
select public.owner_financial_performance_v1('99100000-0000-4000-8000-000000000011',
  (select anchor_date-1 from s3d_correction_period),(select anchor_date from s3d_correction_period)) value;
select is((select value->'operatingExpenses'->>'totalCents' from s4b_expense_two_dates),
  (select value->'operatingExpenses'->>'totalCents' from s4b_expense_report),
  'multi-date aggregation preserves the real off-session original and correction totals');
select is((select value->'operatingExpenses'->>'correctionDeltaCents' from s4b_expense_two_dates),
  (select value->'operatingExpenses'->>'correctionDeltaCents' from s4b_expense_report),
  'multi-date aggregation applies the append-only correction once across a zero-activity date');
select is((select value->'operatingExpenses'->>'totalCents' from s4b_expense_zero_date),'0',
  'the preceding zero-activity date contributes no expense amount');
select is((select value->'operatingExpenses'->>'correctionDeltaCents' from s4b_expense_zero_date),'0',
  'the preceding zero-activity date contributes no correction amount');

reset role;
select throws_ok($$update public.owner_expense_corrections set reason='changed' where original_expense_id='99400000-0000-4000-8000-000000000001'$$,'23514',null,'privileged mutation still fails the append-only trigger');
select throws_ok($$delete from public.owner_expense_corrections where original_expense_id='99400000-0000-4000-8000-000000000001'$$,'23514',null,'privileged deletion still fails the append-only trigger');
set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000012',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000012","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_correct_expense_v1(pg_temp.correction_env(7,'99400000-0000-4000-8000-000000000001','erroneous_reversal','Worker attempt'))$$,'42501','not_authorized','Worker is denied correction authority');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000013',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000013","role":"authenticated","aud":"authenticated"}',true);
select is(public.owner_correct_expense_v1(jsonb_set(
  pg_temp.correction_env(8,'99400000-0000-4000-8000-000000000001','erroneous_reversal','Cross-shop origin')
    ||jsonb_build_object('actorId','99000000-0000-4000-8000-000000000013','actorMembershipId','99200000-0000-4000-8000-000000000013',
      'deviceId','99300000-0000-4000-8000-000000000013','localSequence',108),
  '{shopId}','"99100000-0000-4000-8000-000000000012"'))->>'state',
  'rejected','cross-shop original identifiers do not resolve in another shop');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000011',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000011","role":"authenticated","aud":"authenticated"}',true);
reset role;
update public.shop_memberships set revoked_at=clock_timestamp() where id='99200000-0000-4000-8000-000000000011';
set local role authenticated;
select throws_ok($$select public.owner_correct_expense_v1((select envelope from s3d_results where n=1))$$,'42501','not_authorized','revoked Owner is denied on exact replay');
reset role;
set local role anon;
select throws_ok($$select public.owner_correct_expense_v1((select envelope from s3d_results where n=1))$$,'42501',null,'anonymous caller is denied');
reset role;
set local role service_role;
select throws_ok($$select public.owner_correct_expense_v1((select envelope from s3d_results where n=1))$$,'42501',null,'service role is denied');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000013',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000013","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('99700000-0000-4000-8000-000000000001','99100000-0000-4000-8000-000000000012')$$,
  'same-shop Owner opens an actual session for the closed-session conservation proof');
select lives_ok($$select public.record_opening_cash_float('99100000-0000-4000-8000-000000000012','99800000-0000-4000-8000-000000000010','99700000-0000-4000-8000-000000000001','10000')$$,
  'session cash basis is recorded through the canonical opening-float writer');
select lives_ok($$select public.activate_shop_session('99700000-0000-4000-8000-000000000001')$$,
  'session becomes active through the canonical lifecycle');
select is(public.expense_record(pg_temp.session_expense_env('99500000-0000-4000-8000-000000000020',201,
  '99700000-0000-4000-8000-000000000001','2500'))->>'code','expense_recorded',
  'accepted Owner non-till expense is tied to the real active session');
select is(public.expense_record(pg_temp.session_expense_env('99500000-0000-4000-8000-000000000021',202,
  '99700000-0000-4000-8000-000000000001','500','till_cash','99400000-0000-4000-8000-000000000021'))->>'code','expense_recorded',
  'eligible till-cash expense is physically recorded as an unsupported correction source');
select lives_ok($$select public.begin_shop_closing('99700000-0000-4000-8000-000000000001')$$,
  'Owner begins the close lifecycle before the physical cash count');
select is(public.cash_count(pg_temp.session_cash_env('99500000-0000-4000-8000-000000000022',203,
  '99700000-0000-4000-8000-000000000001','99800000-0000-4000-8000-000000000010','9500'))->>'code','cash_counted',
  'physical cash is counted through the canonical cash-count operation');
select lives_ok($$select public.close_shop_session('99700000-0000-4000-8000-000000000001')$$,
  'session closes through the canonical close lifecycle');
reset role;
create temporary table closed_session_before as
select to_jsonb(s) session_fact,to_jsonb(e) expense_fact,to_jsonb(c) cash_count_fact,to_jsonb(cl) close_fact,
  c.movement_watermark cash_watermark,
  coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'ledgerSeq',m.ledger_seq,'deltaCents',m.delta_cents) order by m.ledger_seq)
    from public.cash_movements m where m.shop_id=s.shop_id and m.shop_session_id=s.id),'[]'::jsonb) session_cash_movements
from public.shop_sessions s
join public.expenses e on e.shop_id=s.shop_id and e.shop_session_id=s.id and e.id='99400000-0000-4000-8000-000000000020'
join public.cash_counts c on c.shop_id=s.shop_id and c.shop_session_id=s.id and c.id='99800000-0000-4000-8000-000000000010'
join public.shop_session_closes cl on cl.shop_id=s.shop_id and cl.session_id=s.id
where s.id='99700000-0000-4000-8000-000000000001';
grant select on closed_session_before to authenticated;
select is((select state from public.shop_sessions where id='99700000-0000-4000-8000-000000000001'), 'closed'::public.shop_session_state,
  'closed-session proof begins only after the persisted close is complete');
set local role authenticated;
select set_config('request.jwt.claim.sub','99000000-0000-4000-8000-000000000013',true);
select set_config('request.jwt.claims','{"sub":"99000000-0000-4000-8000-000000000013","role":"authenticated","aud":"authenticated"}',true);
select is(public.owner_correct_expense_v1(pg_temp.session_correction_env('99600000-0000-4000-8000-000000000021',302,
  '99400000-0000-4000-8000-000000000021'))->>'code','unsupported_expense',
  'accepted till-cash expense cannot be corrected through the non-till bookkeeping operation');
select is(public.owner_correct_expense_v1(pg_temp.session_correction_env('99600000-0000-4000-8000-000000000020',301,
  '99400000-0000-4000-8000-000000000020'))->>'state','accepted',
  'Owner can record a bookkeeping reversal after session close');
select is((select (item->>'amountCents')||':'||(item->'correction'->>'accountingDate')||':'||(item->>'effectiveAmountCents')
  from jsonb_array_elements(public.owner_expense_register_v3('99100000-0000-4000-8000-000000000012',null,null,null,null,10)->'items') item
  where item->>'expenseId'='99400000-0000-4000-8000-000000000020'),
  '2500:'||(clock_timestamp() at time zone 'Africa/Johannesburg')::date::text||':0',
  'V3 preserves original gross expense and exposes correction-date attribution and zero effective amount');
select is((public.owner_report_cash_v4('99100000-0000-4000-8000-000000000012','DAY',
  (clock_timestamp() at time zone 'Africa/Johannesburg')::date)->'financialActivity'->'expenseCorrectionActivity'->>'periodAdjustmentCents'),
  '-2500','V4 recognises the reversal in the correction accounting period');
reset role;
create temporary table closed_session_after as
select to_jsonb(s) session_fact,to_jsonb(e) expense_fact,to_jsonb(c) cash_count_fact,to_jsonb(cl) close_fact,
  c.movement_watermark cash_watermark,
  coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'ledgerSeq',m.ledger_seq,'deltaCents',m.delta_cents) order by m.ledger_seq)
    from public.cash_movements m where m.shop_id=s.shop_id and m.shop_session_id=s.id),'[]'::jsonb) session_cash_movements
from public.shop_sessions s
join public.expenses e on e.shop_id=s.shop_id and e.shop_session_id=s.id and e.id='99400000-0000-4000-8000-000000000020'
join public.cash_counts c on c.shop_id=s.shop_id and c.shop_session_id=s.id and c.id='99800000-0000-4000-8000-000000000010'
join public.shop_session_closes cl on cl.shop_id=s.shop_id and cl.session_id=s.id
where s.id='99700000-0000-4000-8000-000000000001';
select is((select jsonb_build_object('session',session_fact,'expense',expense_fact,'count',cash_count_fact,'close',close_fact,
    'watermark',cash_watermark,'movements',session_cash_movements) from closed_session_after),
  (select jsonb_build_object('session',session_fact,'expense',expense_fact,'count',cash_count_fact,'close',close_fact,
    'watermark',cash_watermark,'movements',session_cash_movements) from closed_session_before),
  'post-close correction leaves original expense, cash movements, count, close result, and watermark unchanged');
select is((select cash_watermark from closed_session_after),(select cash_watermark from closed_session_before),
  'post-close correction preserves the original cash movement watermark');
select is((select count(*)::integer from public.cash_movements where shop_id='99100000-0000-4000-8000-000000000012'
  and operation_id='99600000-0000-4000-8000-000000000020'),0,'bookkeeping correction creates no post-close cash movement');

select lives_ok($$set constraints all immediate$$,
  'deferred canonical operation conservation checks pass for all accepted source and correction operations');
select * from finish();
rollback;
