begin;
select no_plan();

select ok((select count(*)=5 from pg_proc p where p.oid in (
  'public.owner_expense_register_v1(uuid,date,date,text,text,integer,jsonb)'::regprocedure,
  'public.owner_session_history_v1(uuid,integer,jsonb)'::regprocedure,
  'public.owner_last_verified_cash_v1(uuid)'::regprocedure,
  'public.owner_credit_customers_page_v1(uuid,integer,text)'::regprocedure,
  'public.owner_report_cash_v2(uuid,text,date)'::regprocedure)
  and p.prosecdef and p.proconfig @> array['search_path=""']),
  'all Sprint 3A financial RPCs are SECURITY DEFINER with a fixed empty search_path');
select ok(not exists(select 1 from unnest(array[
  'public.owner_expense_register_v1(uuid,date,date,text,text,integer,jsonb)'::regprocedure,
  'public.owner_session_history_v1(uuid,integer,jsonb)'::regprocedure,
  'public.owner_last_verified_cash_v1(uuid)'::regprocedure,
  'public.owner_credit_customers_page_v1(uuid,integer,text)'::regprocedure,
  'public.owner_report_cash_v2(uuid,text,date)'::regprocedure]) f(oid)
  where not has_function_privilege('authenticated',f.oid,'execute')
    or has_function_privilege('anon',f.oid,'execute')
    or has_function_privilege('service_role',f.oid,'execute')),
  'new owner readers grant execute only to authenticated clients');
select ok((select p.prosecdef and p.proconfig @> array['search_path=""']::text[]
  from pg_proc p where p.oid='public.owner_record_operating_expense_v1(jsonb)'::regprocedure)
  and has_function_privilege('authenticated','public.owner_record_operating_expense_v1(jsonb)','execute')
  and not has_function_privilege('anon','public.owner_record_operating_expense_v1(jsonb)','execute')
  and not has_function_privilege('service_role','public.owner_record_operating_expense_v1(jsonb)','execute'),
  'Owner expense command is SECURITY DEFINER with fixed search_path and authenticated-only EXECUTE');
select is((select count(*)::integer from public.expense_categories where code in ('rent','wages','security','communications')
  and is_operating_expense and not requires_purchase),4,'approved Owner operating categories are present with operating flags');
select ok((select is_operating_expense and not requires_purchase from public.expense_categories where code='purchase_transport')
  and (select not is_operating_expense and requires_purchase from public.expense_categories where code='purchase_payment'),
  'purchase transport remains operating expense and purchase payments remain acquisition costs');
select ok(to_regclass('private.expense_receipt_intents') is null
  and to_regclass('private.expense_receipt_finalizations') is null
  and to_regprocedure('public.create_expense_receipt_intent(uuid,uuid,uuid)') is null
  and to_regprocedure('public.finalize_expense_receipt(uuid,uuid,uuid,text,text,text,text,bigint,text,text,text,text)') is null
  and not exists(select 1 from storage.buckets where id='shop-expense-receipts'),
  'Sprint 3B has no deferred receipt tables, RPCs or storage bucket');
select ok(not has_table_privilege('authenticated','public.expenses','select')
  and not has_table_privilege('authenticated','public.cash_counts','select')
  and not has_table_privilege('authenticated','public.credit_obligations','select'),
  'financial raw-table privacy remains intact');
select lives_ok($$select private.assert_sprint13_2a_capabilities()$$,
  'credit reader is registered in the frozen canonical ledger-consumer capability set');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('98000000-0000-4000-8000-000000000001','authenticated','authenticated','s3a-owner@example.test','',now(),'{}','{}'),
 ('98000000-0000-4000-8000-000000000002','authenticated','authenticated','s3a-worker@example.test','',now(),'{}','{}'),
 ('98000000-0000-4000-8000-000000000003','authenticated','authenticated','s3a-other-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('98100000-0000-4000-8000-000000000001','Sprint 3A Shop A'),
 ('98100000-0000-4000-8000-000000000002','Sprint 3A Shop B');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('98200000-0000-4000-8000-000000000001','98100000-0000-4000-8000-000000000001','98000000-0000-4000-8000-000000000001','owner'),
 ('98200000-0000-4000-8000-000000000002','98100000-0000-4000-8000-000000000001','98000000-0000-4000-8000-000000000002','worker'),
 ('98200000-0000-4000-8000-000000000003','98100000-0000-4000-8000-000000000002','98000000-0000-4000-8000-000000000003','owner');

create function pg_temp.uid(prefix text,n integer) returns uuid language sql immutable as
$$ select (prefix||'-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
revoke all on function pg_temp.uid(text,integer) from public;
grant execute on function pg_temp.uid(text,integer) to authenticated;
create function pg_temp.env(op uuid,actor uuid,seq bigint,payload jsonb,session uuid,version integer default 1,
  deps jsonb default '[]'::jsonb)
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','expense.record','payloadVersion',version,
    'shopId','98100000-0000-4000-8000-000000000001','actorId',actor,
    'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='98100000-0000-4000-8000-000000000001' and m.user_id=actor and m.revoked_at is null),
    'deviceId',pg_temp.uid('98300000',case when actor='98000000-0000-4000-8000-000000000002' then 2 else 1 end),
    'localSequence',seq,'shopSessionId',session,'clientCreatedAt',clock_timestamp()-interval '1 minute',
    'timezone','Africa/Johannesburg','dependencyIds',deps,'payload',payload)
$$;
revoke all on function pg_temp.env(uuid,uuid,bigint,jsonb,uuid,integer,jsonb) from public;
grant execute on function pg_temp.env(uuid,uuid,bigint,jsonb,uuid,integer,jsonb) to authenticated;
create function pg_temp.cash_env(op uuid,seq bigint,session uuid,count_id uuid,counted_cents text)
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','cash.count','payloadVersion',1,
    'shopId','98100000-0000-4000-8000-000000000001','actorId','98000000-0000-4000-8000-000000000001',
    'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='98100000-0000-4000-8000-000000000001'
      and m.user_id='98000000-0000-4000-8000-000000000001' and m.revoked_at is null),
    'deviceId',pg_temp.uid('98300000',1),'localSequence',seq,'shopSessionId',session,
    'clientCreatedAt',clock_timestamp()-interval '1 minute','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
    'payload',jsonb_build_object('countId',count_id,'countedCents',counted_cents))
$$;
revoke all on function pg_temp.cash_env(uuid,bigint,uuid,uuid,text) from public;
grant execute on function pg_temp.cash_env(uuid,bigint,uuid,uuid,text) to authenticated;
create function pg_temp.close_operation_env(op uuid,op_type text,seq bigint,target_session uuid,payload jsonb)
returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',op_type,
  'payloadVersion',case when op_type in ('cash.count','expense.record') then 2 else 1 end,
  'shopId','98100000-0000-4000-8000-000000000006','actorId','98000000-0000-4000-8000-000000000002',
  'actorMembershipId','98200000-0000-4000-8000-000000000008','deviceId','98300000-0000-4000-8000-000000000006',
  'localSequence',seq,'shopSessionId',target_session,'clientCreatedAt',clock_timestamp(),
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
revoke all on function pg_temp.close_operation_env(uuid,text,bigint,uuid,jsonb) from public;
grant execute on function pg_temp.close_operation_env(uuid,text,bigint,uuid,jsonb) to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is(jsonb_array_length(public.owner_expense_register_v1('98100000-0000-4000-8000-000000000001')->'items'),0,
  'empty expense register is a valid empty page');
select is(jsonb_array_length(public.owner_session_history_v1('98100000-0000-4000-8000-000000000001')->'items'),0,
  'empty session history is a valid empty page');
select is(public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000001')->>'availability','NO_VERIFIED_CASH',
  'no prior count is explicitly unavailable as verified cash');
select is(jsonb_array_length(public.owner_credit_customers_page_v1('98100000-0000-4000-8000-000000000001')->'items'),0,
  'empty credit customer page is valid');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->>'definitionVersion','2',
  'cash quality disclosure uses a versioned report contract');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->>'quality','UNKNOWN',
  'empty period quality is UNKNOWN');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->'qualityDisclosure'->>'missingCountSessions','0',
  'empty period reports no missing-count sessions');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->'reconciliation','null'::jsonb,
  'empty-period report preserves the R2 no-session semantics');

select lives_ok($$select public.open_shop_session('98400000-0000-4000-8000-000000000001','98100000-0000-4000-8000-000000000001')$$,
  'Owner opens a populated reader fixture session');
select lives_ok($$select public.record_opening_cash_float('98100000-0000-4000-8000-000000000001','98500000-0000-4000-8000-000000000001','98400000-0000-4000-8000-000000000001','10000')$$,
  'Owner records a known opening cash basis');
select lives_ok($$select public.activate_shop_session('98400000-0000-4000-8000-000000000001')$$,
  'Owner activates a populated reader fixture session');
create temporary table s3a_session_fixture as
  select '98400000-0000-4000-8000-000000000001'::uuid session_id;
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->>'quality','INCOMPLETE',
  'active in-progress period cannot be marked GOOD');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->'period'->>'status','IN_PROGRESS',
  'active fixture is an in-progress base period');
select is((public.expense_record(pg_temp.env(pg_temp.uid('98700000',5),'98000000-0000-4000-8000-000000000001',4,
  jsonb_build_object('expenseId',pg_temp.uid('98800000',5),'categoryCode','utilities','description','Waiting expense','amountCents','125','paymentSource','till_cash'),
  (select session_id from s3a_session_fixture),1,jsonb_build_array(pg_temp.uid('98700000',998))))->>'state'),
  'awaiting_dependencies','cash-affecting Owner operation waits on its declared unresolved dependency');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->>'quality','INCOMPLETE',
  'pending cash-affecting work degrades a known-basis period to INCOMPLETE');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->'qualityDisclosure'->>'pendingCashAffectingOperations','1',
  'incomplete quality discloses its pending cash-affecting operation count');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->'qualityDisclosure'->>'needsAttentionOperations','0',
  'the incomplete-only fixture has no higher-priority attention warning');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->>'quality','INCOMPLETE',
  'incomplete period without a higher-priority warning remains INCOMPLETE');
create temporary table s3b_owner_expense_envelope as select pg_temp.env(pg_temp.uid('98710000',1),
  '98000000-0000-4000-8000-000000000001',40,
  jsonb_build_object('expenseId',pg_temp.uid('98810000',1),'categoryCode','rent','description','Monthly rent',
    'amountCents','15000','paymentSource','non_till'),(select session_id from s3a_session_fixture)) envelope;
grant select on s3b_owner_expense_envelope to authenticated,anon,service_role;
create temporary table s3b_owner_first_result as
  select public.owner_record_operating_expense_v1((select envelope from s3b_owner_expense_envelope)) result;
grant select on s3b_owner_first_result to authenticated,anon,service_role;
select 'S3B_RPC_OWNER_EXPENSE='||result::text from s3b_owner_first_result;
select is((select result->>'code' from s3b_owner_first_result),
  'expense_recorded','Owner wrapper records an operating category through canonical expense.record');
create temporary table s3b_owner_replay_result as
  select public.owner_record_operating_expense_v1((select envelope from s3b_owner_expense_envelope)) result;
grant select on s3b_owner_replay_result to authenticated,anon,service_role;
select 'S3B_RPC_OWNER_EXPENSE_REPLAY='||result::text from s3b_owner_replay_result;
select is((select result->>'replayed' from s3b_owner_replay_result),'true','exact Owner expense replay is marked as replayed');
select is((select result-'replayed' from s3b_owner_replay_result),
  (select result-'replayed' from s3b_owner_first_result),'exact replay preserves the original canonical operation result');
select is((public.owner_record_operating_expense_v1(jsonb_set((select envelope from s3b_owner_expense_envelope),
  '{payload,description}','"Changed rent"'))->>'kind'),'conflict','changed payload cannot reuse the expense operation ID');
select throws_ok($$select public.owner_record_operating_expense_v1(jsonb_set((select envelope from s3b_owner_expense_envelope),
  '{payload,categoryCode}','"purchase_payment"'))$$,'22023','unsupported_operating_expense_category',
  'Owner wrapper refuses purchase acquisition payments');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_record_operating_expense_v1((select envelope from s3b_owner_expense_envelope))$$,
  '42501','not_authorized','Worker cannot use Owner expense wrapper');
select is((public.expense_record(pg_temp.env(pg_temp.uid('98710000',2),'98000000-0000-4000-8000-000000000002',41,
  jsonb_build_object('expenseId',pg_temp.uid('98810000',2),'categoryCode','rent','description','Worker rent',
    'amountCents','15000','paymentSource','till_cash'),(select session_id from s3a_session_fixture),2))->>'code'),
  'not_authorized','Worker v2 cannot use categories restricted to Owners');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000003',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000003","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_record_operating_expense_v1((select envelope from s3b_owner_expense_envelope))$$,
  '42501','not_authorized','cross-shop Owner cannot use the expense writer for another shop');
reset role;
set local role anon;
select throws_ok($$select public.owner_record_operating_expense_v1((select envelope from s3b_owner_expense_envelope))$$,
  '42501',null,'anonymous caller cannot use Owner expense writer');
reset role;
set local role service_role;
select throws_ok($$select public.owner_record_operating_expense_v1((select envelope from s3b_owner_expense_envelope))$$,
  '42501',null,'service role cannot use the Owner expense entry point');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is((public.expense_record(pg_temp.env(pg_temp.uid('98700000',1),'98000000-0000-4000-8000-000000000001',1,
  jsonb_build_object('expenseId',pg_temp.uid('98800000',1),'categoryCode','utilities','description','Utility bill','amountCents','1000','paymentSource','till_cash'),
  (select session_id from s3a_session_fixture)))->>'code'),'expense_recorded','Owner records a till-cash utilities expense');
select is((public.expense_record(pg_temp.env(pg_temp.uid('98700000',2),'98000000-0000-4000-8000-000000000001',2,
  jsonb_build_object('expenseId',pg_temp.uid('98800000',2),'categoryCode','supplies','description','Cleaning supplies','amountCents','300','paymentSource','non_till'),
  (select session_id from s3a_session_fixture)))->>'code'),'expense_recorded','Owner records a non-till supplies expense');
select is((public.expense_record(pg_temp.env(pg_temp.uid('98700000',3),'98000000-0000-4000-8000-000000000001',3,
  jsonb_build_object('expenseId',pg_temp.uid('98800000',3),'categoryCode','bank_charges','description','Bank fee','amountCents','200','paymentSource','non_till'),
  (select session_id from s3a_session_fixture)))->>'code'),'expense_recorded','Owner records a second category and payment-source combination');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is((public.expense_record(pg_temp.env(pg_temp.uid('98700000',4),'98000000-0000-4000-8000-000000000002',1,
  jsonb_build_object('expenseId',pg_temp.uid('98800000',4),'categoryCode','supplies','description','Supplies','amountCents','50','paymentSource','till_cash'),
  (select session_id from s3a_session_fixture),2))->>'code'),'expense_recorded','Worker v2 expense retains its actor attribution');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is((public.expense_record(pg_temp.env(pg_temp.uid('98700000',6),'98000000-0000-4000-8000-000000000002',2,
  jsonb_build_object('expenseId',pg_temp.uid('98800000',6),'categoryCode','utilities','description','Malformed cash expense','amountCents','bad','paymentSource','till_cash'),
  (select session_id from s3a_session_fixture),2))->>'state'),'rejected',
  'cash-affecting malformed Worker operation remains visible as rejected attention');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->>'quality','NEEDS_ATTENTION',
  'needs-attention operations outrank incomplete disclosures when basis is known');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
create temporary table s3a_expense_page_one as
  select public.owner_expense_register_v1('98100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date),((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)+1,null,null,2,null) result;
create temporary table s3a_expense_page_two as
  select public.owner_expense_register_v1('98100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date),((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)+1,null,null,2,
    (select result->'nextCursor' from s3a_expense_page_one)) result;
select is(jsonb_array_length((select result->'items' from s3a_expense_page_one)),2,
  'expense register returns the requested first page');
select ok((select (result->>'hasMore')::boolean and result->'nextCursor'<>'null'::jsonb from s3a_expense_page_one),
  'expense register returns a continuation cursor when more rows exist');
select is(jsonb_array_length((select result->'items' from s3a_expense_page_two)),2,
  'expense keyset cursor returns the remaining rows');
select is((select count(distinct expense_id)::integer from (
    select x.value->>'expenseId' expense_id from s3a_expense_page_one p cross join lateral jsonb_array_elements(p.result->'items') x
    union all
    select x.value->>'expenseId' from s3a_expense_page_two p cross join lateral jsonb_array_elements(p.result->'items') x) pages),4,
  'expense pages contain all four immutable facts without duplicates');
select ok(exists(select 1 from s3a_expense_page_one p cross join lateral jsonb_array_elements(p.result->'items') x
    where x.value->>'actorRole'='worker') or exists(select 1 from s3a_expense_page_two p cross join lateral jsonb_array_elements(p.result->'items') x
    where x.value->>'actorRole'='worker'),'expense rows disclose the operation actor role');

-- Exercise a 1,055-customer shop where only the final 55 customers have
-- obligations. This stresses keyset pagination past a large no-credit prefix.
-- Customer facts use the guarded insert boundary; obligations use the existing
-- legacy-ledger writer. No customer identity data is copied.
reset role;
do $customer_fixture$
declare i integer; customer_id uuid;
begin
  for i in 1..1055 loop
    customer_id:=('98900000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid;
    perform set_config('avyl.customer_write','trusted:98100000-0000-4000-8000-000000000001:'||customer_id::text,true);
    insert into public.customers(shop_id,id,created_by)
    values('98100000-0000-4000-8000-000000000001',customer_id,'98000000-0000-4000-8000-000000000001');
  end loop;
  perform set_config('avyl.customer_write','untrusted',true);
end
$customer_fixture$;
select is((select count(*)::integer from public.customers where shop_id='98100000-0000-4000-8000-000000000001'),1055,
  'large credit fixture contains the expected registered-customer population');
reset role;
explain (analyze,buffers,timing) with rows as materialized (
 select e.id,e.shop_session_id,s.business_date,e.recorded_at,e.category_code,c.label category_label,
   c.is_operating_expense,e.payment_source,e.amount_cents::text amount_cents,e.description,o.actor_role::text actor_role
 from public.expenses e join public.shop_sessions s on s.shop_id=e.shop_id and s.id=e.shop_session_id
 join public.expense_categories c on c.code=e.category_code
 join public.operations o on o.shop_id=e.shop_id and o.operation_id=e.operation_id
 where e.shop_id='98100000-0000-4000-8000-000000000001'
 order by e.recorded_at desc,e.id desc limit 2
) select * from rows;
explain (analyze,buffers,timing) select s.id,s.business_date,s.state,s.opened_at,s.closed_at
 from public.shop_sessions s where s.shop_id='98100000-0000-4000-8000-000000000001'
 order by s.business_date desc,s.opened_at desc,s.id desc limit 51;
explain (analyze,buffers,timing) select count(*) filter(where s.state in ('closing','closed') and countrow.id is null),
 count(*) filter(where close.mode='exception'),
 count(*) filter(where countrow.id is not null and countrow.variance_cents<>0
   and private.cash_variance_review_state(s.shop_id,countrow.id)->>'status'<>'CLOSED')
 from public.shop_sessions s left join public.shop_session_closes close on close.shop_id=s.shop_id and close.session_id=s.id
 left join lateral (select c.* from public.cash_counts c where c.shop_id=s.shop_id and c.shop_session_id=s.id
   and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h
     where h.shop_id=s.shop_id and h.session_id=s.id and h.to_state='closing')
   and not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id)
   order by c.recorded_at desc,c.id desc limit 1) countrow on true
 where s.shop_id='98100000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
do $credit_fixture$
declare i integer; customer_id uuid; obligation_id uuid; result jsonb;
begin
  for i in 1001..1055 loop
    customer_id:=('98900000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid;
    obligation_id:=('98910000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid;
    result:=public.record_legacy_credit_balance('98100000-0000-4000-8000-000000000001',obligation_id,
      customer_id,'5000',(transaction_timestamp()::date)::text,null::text);
    if result->>'code'<>'legacy_credit_recorded' then raise exception 'credit_test_obligation_failed:%',result; end if;
  end loop;
end
$credit_fixture$;
create temporary table s3a_credit_page_one as
  select public.owner_credit_customers_page_v1('98100000-0000-4000-8000-000000000001',50,null) result;
create temporary table s3a_credit_page_two as
  select public.owner_credit_customers_page_v1('98100000-0000-4000-8000-000000000001',50,
    (select result->>'nextCursor' from s3a_credit_page_one)) result;
select 'S3A_RUNTIME_ONE|'||jsonb_build_object(
 'expensePage',public.owner_expense_register_v1('98100000-0000-4000-8000-000000000001',null,null,null,null,1,null),
 'sessionHistory',public.owner_session_history_v1('98100000-0000-4000-8000-000000000001'),
 'lastVerifiedCash',public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000001'),
 'creditPageOne',(select result from s3a_credit_page_one),
 'creditPageTwo',(select result from s3a_credit_page_two),
 'cashReport',public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)))::text;
select is(jsonb_array_length((select result->'items' from s3a_credit_page_one)),50,
  'credit visibility first page exceeds the former 50-customer ceiling through pagination');
select ok((select (result->>'hasMore')::boolean and length(result->>'nextCursor')=32 from s3a_credit_page_one),
  'credit page returns a stable full-width cursor');
select is(jsonb_array_length((select result->'items' from s3a_credit_page_two)),5,
  'credit continuation page contains all remaining customers');
select is((select count(distinct customer_ref)::integer from (
    select x.value->>'customerRef' customer_ref from s3a_credit_page_one p cross join lateral jsonb_array_elements(p.result->'items') x
    union all
    select x.value->>'customerRef' from s3a_credit_page_two p cross join lateral jsonb_array_elements(p.result->'items') x) pages),55,
  'credit pages contain all 55 customers with no duplicate or missing records');
select ok(not (select (result->>'hasMore')::boolean from s3a_credit_page_two),
  'final credit page has no continuation cursor');
select is(jsonb_array_length(public.owner_expense_register_v1('98100000-0000-4000-8000-000000000001',
  ((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date),((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)+1,'utilities','till_cash',50,null)->'items'),1,
  'expense category and payment-source filters intersect');
select is(jsonb_array_length(public.owner_expense_register_v1('98100000-0000-4000-8000-000000000001',
  ((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)-1,((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date),'utilities',null,50,null)->'items'),0,
  'expense date filter excludes rows outside the half-open session business-date period');
select is((public.owner_session_history_v1('98100000-0000-4000-8000-000000000001')->'items'->0->>'state'),'ACTIVE',
  'session history includes the current active session');
select is((public.owner_session_history_v1('98100000-0000-4000-8000-000000000001')->'items'->0->>'missingCount'),'false',
  'an active session with no close count is not reported as a missing closing count');
select is((public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->'reconciliation'->>'R2'),'PASS',
  'cash report v2 preserves the existing R2 reconciliation result');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))
  ->'qualityDisclosure'->>'pendingCashAffectingOperations','1',
  'quality disclosure counts the real dependency-waiting cash expense');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))
  ->'qualityDisclosure'->>'needsAttentionOperations','2',
  'quality disclosure counts both rejected cash-affecting Worker operations');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))
  ->'qualityDisclosure'->>'possibleUnsyncedActivity','true',
  'quality disclosure reports the stale Worker device while the session remains active');

select throws_ok($$select public.owner_expense_register_v1('98100000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date),((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date),'utilities',null,50,null)$$,
  '22023','invalid_period','expense date ranges are half-open and must be ordered');
select throws_ok($$select public.owner_session_history_v1('98100000-0000-4000-8000-000000000001',50,'{"businessDate":"2026-11-01","openedAt":"2026-11-01T00:00:00Z","sessionId":"98100000-0000-4000-8000-000000000001","extra":true}')$$,
  '22023','invalid_cursor','session cursors reject extra fields');
select throws_ok($$select public.owner_credit_customers_page_v1('98100000-0000-4000-8000-000000000001',0,null)$$,
  '22023','invalid_limit','credit pages reject zero page sizes');
select throws_ok($$select public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000002')$$,
  '42501','not_authorized','Owner reader refuses a cross-shop target');
reset role;

set local role anon;
select throws_ok($$select public.owner_expense_register_v1('98100000-0000-4000-8000-000000000001')$$,
  '42501',null,'anonymous role cannot execute an Owner financial reader');
reset role;
set local role service_role;
select throws_ok($$select public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))$$,
  '42501',null,'service role cannot execute an Owner financial reader');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_session_history_v1('98100000-0000-4000-8000-000000000001')$$,
  '42501','not_authorized','Worker cannot read Owner session history');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000003',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000003","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_expense_register_v1('98100000-0000-4000-8000-000000000001')$$,
  '42501','not_authorized','Owner of another shop cannot read expenses');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.begin_shop_closing('98400000-0000-4000-8000-000000000001')$$,
  'Owner begins the legal close transition for the populated session');
select is((public.cash_count(pg_temp.cash_env('98700000-0000-4000-8000-000000000007',5,
  '98400000-0000-4000-8000-000000000001','98800000-0000-4000-8000-000000000007','9000'))->>'code'),
  'cash_counted','canonical cash-count writer records a 50-cent nonzero variance');
select lives_ok($$select public.close_shop_session('98400000-0000-4000-8000-000000000001')$$,
  'cash-counted legacy session closes through the legal lifecycle transition');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is((public.owner_session_history_v1('98100000-0000-4000-8000-000000000001')->'items'->0->>'varianceCents'),'50',
  'session history exposes the nonzero cash variance without recalculation');
select is((public.owner_session_history_v1('98100000-0000-4000-8000-000000000001')->'items'->0->>'reviewState'),'OPEN',
  'unreviewed counted variance is disclosed as open');
select is((public.review_cash_variance('98100000-0000-4000-8000-000000000001','98400000-0000-4000-8000-000000000001',
  (select max(seq) from public.shop_session_state_history where session_id='98400000-0000-4000-8000-000000000001' and to_state='closing'),
  '98800000-0000-4000-8000-000000000007','REVIEWED','Reviewed by S3A fixture',0,'99400000-0000-4000-8000-000000000001')->>'code'),
  'accepted','Owner can explicitly review a nonzero cash variance');
select is((public.owner_session_history_v1('98100000-0000-4000-8000-000000000001')->'items'->0->>'reviewState'),'CLOSED',
  'REVIEWED variance becomes closed in the read model');
select is((public.review_cash_variance('98100000-0000-4000-8000-000000000001','98400000-0000-4000-8000-000000000001',
  (select max(seq) from public.shop_session_state_history where session_id='98400000-0000-4000-8000-000000000001' and to_state='closing'),
  '98800000-0000-4000-8000-000000000007','REOPENED','Reopened for recount',1,'99400000-0000-4000-8000-000000000002')->>'code'),
  'accepted','Owner can reopen the variance review');
select is((public.owner_session_history_v1('98100000-0000-4000-8000-000000000001')->'items'->0->>'reviewState'),'OPEN',
  'REOPENED variance returns to open review status');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000001','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))
  ->'qualityDisclosure'->>'unreviewedVariances','1',
  'cash report v2 discloses the reopened nonzero variance');
reset role;

-- A counted legacy close is intentionally not represented as verified cash.
select is((public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000001')->>'availability'),'NO_VERIFIED_CASH',
  'a counted legacy close without canonical close evidence is not verified cash');
select is(public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000001')->>'countedCashCents',null,
  'an unqualified legacy count is not surfaced as a verified amount');
reset role;
select lives_ok($$select private.assert_required_check_semantics()$$,
  'CK19 and the complete approved closing-regime CHECK manifest pass semantic validation');
select ok(rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid),
  'canonical writer membership shape is intact before capability activation');
select ok(rcss_resolution.resolution_boundary_intact(),
  'repinned C1-C7 capability boundary is intact immediately before activation');
select lives_ok($$select private.assert_sprint13_3_capabilities()$$,
  'complete Sprint 13 capability checker passes immediately before activation');
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select public.enable_closing_regime_activation('s3a-suite-480','98000000-0000-4000-8000-000000000001')$$,
  'isolated deployment preflight activates the approved closing regime after the C1-C7 repin and canonical role-graph restoration');
reset role;

-- A canonical v2 lifecycle with actual Worker cash and stock count facts
-- provides the AVAILABLE verified-cash fixture.
insert into public.shops(id,name) values ('98100000-0000-4000-8000-000000000006','Sprint 3A Canonical Counted Cash Shop');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('98200000-0000-4000-8000-000000000007','98100000-0000-4000-8000-000000000006','98000000-0000-4000-8000-000000000001','owner'),
 ('98200000-0000-4000-8000-000000000008','98100000-0000-4000-8000-000000000006','98000000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by)
values('98100000-0000-4000-8000-000000000006','98300000-0000-4000-8000-000000000006','98000000-0000-4000-8000-000000000002');
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('98400000-0000-4000-8000-000000000006','98100000-0000-4000-8000-000000000006')$$,
 'Owner opens the canonical counted-cash fixture session');
select lives_ok($$select public.record_opening_cash_float('98100000-0000-4000-8000-000000000006','98500000-0000-4000-8000-000000000006','98400000-0000-4000-8000-000000000006','700')$$,
 'Owner records a known opening float of 700 cents');
select lives_ok($$select public.activate_shop_session('98400000-0000-4000-8000-000000000006')$$,
 'Owner activates the canonical counted-cash fixture session');
reset role;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select public.activate_stock_count_regime('98100000-0000-4000-8000-000000000006','98000000-0000-4000-8000-000000000001')$$,
 'service role activates the stock-count regime for the valid Owner and active session before v2 closing begins');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.begin_shop_closing_v2('98400000-0000-4000-8000-000000000006',3)$$,
 'Owner begins the canonical v2 closing attempt');
create function pg_temp.owner_precount_expense_env(op uuid,seq bigint,payload jsonb)
returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','expense.record','payloadVersion',1,
  'shopId','98100000-0000-4000-8000-000000000006','actorId','98000000-0000-4000-8000-000000000001',
  'actorMembershipId','98200000-0000-4000-8000-000000000007','deviceId','98300000-0000-4000-8000-000000000009',
  'localSequence',seq,'shopSessionId','98400000-0000-4000-8000-000000000006','clientCreatedAt',clock_timestamp(),
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
revoke all on function pg_temp.owner_precount_expense_env(uuid,bigint,jsonb) from public;
grant execute on function pg_temp.owner_precount_expense_env(uuid,bigint,jsonb) to authenticated;
select is((public.owner_record_operating_expense_v1(pg_temp.owner_precount_expense_env('98710000-0000-4000-8000-000000000009',60,
  jsonb_build_object('expenseId','98810000-0000-4000-8000-000000000009','categoryCode','communications','description','Closing internet',
    'amountCents','75','paymentSource','non_till')))->>'code'),'expense_recorded',
  'Owner non-till operating expense is accepted in CLOSING before the count');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
create temporary table canonical_stock_context(result jsonb);
insert into canonical_stock_context select public.list_count_scope('98100000-0000-4000-8000-000000000006','98400000-0000-4000-8000-000000000006');
select is((public.stock_count_submit(pg_temp.close_operation_env('98700000-0000-4000-8000-000000000006','stock.count_submit',1,
 '98400000-0000-4000-8000-000000000006',jsonb_build_object('countId','98800000-0000-4000-8000-000000000007',
 'closingAttemptSeq',((select result->'blindContext' from canonical_stock_context)->>'closingAttemptSeq')::integer,
 'blindContext',(select result->'blindContext' from canonical_stock_context),'localUnsyncedPhysicalCount',0,'lines','[]'::jsonb)))->>'code'),
 'stock_count_recorded','Worker completes the canonical stock count');
create temporary table canonical_cash_context(result jsonb);
insert into canonical_cash_context select public.get_cash_count_context('98100000-0000-4000-8000-000000000006','98400000-0000-4000-8000-000000000006');
create temporary table canonical_cash_result(result jsonb);
insert into canonical_cash_result select public.cash_count(pg_temp.close_operation_env('98700000-0000-4000-8000-000000000007','cash.count',2,
 '98400000-0000-4000-8000-000000000006',jsonb_build_object('countId','98800000-0000-4000-8000-000000000006',
 'countedCents','735','blindContext',(select result from canonical_cash_context),
 'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))));
select is((select result->>'code' from canonical_cash_result),
 'cash_counted','Worker records the actual physical cash count through the canonical writer');
reset role;
select is((select mode||':'||cash_status||':'||stock_status from public.shop_session_closes where session_id='98400000-0000-4000-8000-000000000006'),null,
 'canonical close fact is absent until the Owner invokes the v2 close command');
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
create function pg_temp.owner_closing_expense_env(op uuid,seq bigint,payload jsonb)
returns jsonb language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','expense.record','payloadVersion',1,
  'shopId','98100000-0000-4000-8000-000000000006','actorId','98000000-0000-4000-8000-000000000001',
  'actorMembershipId','98200000-0000-4000-8000-000000000007','deviceId','98300000-0000-4000-8000-000000000009',
  'localSequence',seq,'shopSessionId','98400000-0000-4000-8000-000000000006','clientCreatedAt',clock_timestamp(),
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
revoke all on function pg_temp.owner_closing_expense_env(uuid,bigint,jsonb) from public;
grant execute on function pg_temp.owner_closing_expense_env(uuid,bigint,jsonb) to authenticated;
reset role;
create temporary table s3b_count_preservation as
  select (select count(*) from public.cash_counts where shop_id='98100000-0000-4000-8000-000000000006') cash_count_rows,
    (select count(*) from public.cash_movements where shop_id='98100000-0000-4000-8000-000000000006') movements,
    (select count(*) from public.inventory_movements where shop_id='98100000-0000-4000-8000-000000000006') stock_movements,
    (select count(*) from public.credit_obligations where shop_id='98100000-0000-4000-8000-000000000006') credit_obligations,
    (select variance_cents from public.cash_counts where id='98800000-0000-4000-8000-000000000006') variance_cents;
grant select on s3b_count_preservation to authenticated;
set local role authenticated;
select is((public.owner_record_operating_expense_v1(pg_temp.owner_closing_expense_env('98710000-0000-4000-8000-000000000006',50,
  jsonb_build_object('expenseId','98810000-0000-4000-8000-000000000006','categoryCode','rent','description','Closing rent',
    'amountCents','75','paymentSource','non_till')))->>'code'),'expense_recorded',
  'Owner non-till operating expense is accepted in CLOSING after the cash count');
reset role;
select is((select count(*) from public.cash_movements where shop_id='98100000-0000-4000-8000-000000000006'),
  (select movements from s3b_count_preservation),'closing non-till expense creates no cash movement');
select is((select count(*) from public.inventory_movements where shop_id='98100000-0000-4000-8000-000000000006'),
  (select stock_movements from s3b_count_preservation),'operating expense creates no stock movement');
select is((select count(*) from public.credit_obligations where shop_id='98100000-0000-4000-8000-000000000006'),
  (select credit_obligations from s3b_count_preservation),'operating expense creates no credit adjustment or obligation');
select is((select count(*) from public.cash_counts where shop_id='98100000-0000-4000-8000-000000000006'),
  (select cash_count_rows from s3b_count_preservation),'closing non-till expense leaves counted cash facts unchanged');
select is((select variance_cents from public.cash_counts where id='98800000-0000-4000-8000-000000000006'),
  (select variance_cents from s3b_count_preservation),'closing non-till expense leaves the existing variance unchanged');
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is((public.owner_record_operating_expense_v1(pg_temp.owner_closing_expense_env('98710000-0000-4000-8000-000000000007',51,
  jsonb_build_object('expenseId','98810000-0000-4000-8000-000000000007','categoryCode','rent','description','Closing till rent',
    'amountCents','75','paymentSource','till_cash')))->>'code'),'session_cash_counted',
  'till-cash expense remains blocked after the closing cash count');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is((public.expense_record(pg_temp.close_operation_env('98710000-0000-4000-8000-000000000008','expense.record',52,
 '98400000-0000-4000-8000-000000000006',jsonb_build_object('expenseId','98810000-0000-4000-8000-000000000008',
 'categoryCode','supplies','description','Supplies','amountCents','75','paymentSource','till_cash')))->>'code'),
 'session_not_active','Worker v2 remains ACTIVE-only while a session is CLOSING');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.close_shop_session_v2('98400000-0000-4000-8000-000000000006',3,'98800000-0000-4000-8000-000000000008','{"countId":"98800000-0000-4000-8000-000000000006"}'::jsonb)$$,
 'Owner closes the session through the canonical v2 command after both counts');
reset role;
create temporary table s3b_expected_close_timestamp as
  select closed_at from public.shop_sessions where id='98400000-0000-4000-8000-000000000006';
grant select on s3b_expected_close_timestamp to authenticated;
select is((select mode||':'||cash_status||':'||stock_status from public.shop_session_closes where session_id='98400000-0000-4000-8000-000000000006'),
 'normal:satisfied:satisfied','normal close fact records satisfied cash and stock evidence');
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is((public.owner_record_operating_expense_v1(pg_temp.owner_closing_expense_env('98710000-0000-4000-8000-000000000010',62,
  jsonb_build_object('expenseId','98810000-0000-4000-8000-000000000010','categoryCode','rent','description','Post-close rent',
    'amountCents','75','paymentSource','non_till')))->>'code'),'session_not_active',
  'CLOSED sessions reject new Owner expense operations');
select 'S3A_RPC_EXPENSE_REGISTER='||public.owner_expense_register_v1('98100000-0000-4000-8000-000000000006')::text;
select 'S3A_RPC_SESSION_HISTORY='||public.owner_session_history_v1('98100000-0000-4000-8000-000000000006')::text;
select 'S3A_RPC_LAST_VERIFIED_CASH='||public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000006')::text;
select 'S3A_RPC_CREDIT_PAGE='||public.owner_credit_customers_page_v1('98100000-0000-4000-8000-000000000006')::text;
select 'S3A_RPC_CASH_REPORT='||public.owner_report_cash_v2('98100000-0000-4000-8000-000000000006','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))::text;
select is(public.owner_session_history_v1('98100000-0000-4000-8000-000000000006')->'items'->0->>'countedCashCents','735',
 'session history preserves the physical Worker count');
select is(public.owner_session_history_v1('98100000-0000-4000-8000-000000000006')->'items'->0->>'expectedCashCents','700',
 'session history reports the known opening-float basis exactly');
select is(public.owner_session_history_v1('98100000-0000-4000-8000-000000000006')->'items'->0->>'missingCount','false',
 'a recorded Worker cash count is not disclosed as missing');
select is(public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000006')->>'availability','AVAILABLE',
 'a valid canonical counted normal close makes verified cash AVAILABLE');
select is(public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000006')->>'countedCashCents','735',
 'AVAILABLE verified cash preserves the actual physical counted amount');
select is(public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000006')->>'sessionId',
 '98400000-0000-4000-8000-000000000006','AVAILABLE verified cash identifies its closing session');
select is((public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000006')->>'sessionClosedAt')::timestamptz,
 (select closed_at from s3b_expected_close_timestamp),
 'AVAILABLE verified cash identifies the canonical close timestamp');
select is(public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000006')->>'expectedCashCents','700',
 'AVAILABLE verified cash includes the exact expected amount');
select is(public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000006')->>'varianceCents','35',
 'AVAILABLE verified cash includes the exact close variance');
select is(public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000006')->>'basisSource','opening_float',
 'AVAILABLE verified cash identifies the known opening basis');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000006','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->>'quality','NEEDS_ATTENTION',
 'known-basis closed period discloses its unreviewed nonzero variance');
select is((public.review_cash_variance('98100000-0000-4000-8000-000000000006','98400000-0000-4000-8000-000000000006',
  (select max(seq) from public.shop_session_state_history where session_id='98400000-0000-4000-8000-000000000006' and to_state='closing'),
  '98800000-0000-4000-8000-000000000006','REVIEWED','Reviewed canonical counted close',0,'99400000-0000-4000-8000-000000000003')->>'code'),
 'accepted','Owner closes the variance review for the otherwise complete period');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000006','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->>'quality','NEEDS_ATTENTION',
 'a closed known-basis period retains the separate needs-attention expense warning');

-- A separate, clean canonical close proves GOOD without the deliberate warning
-- operations in the primary CC22 fixture.
reset role;
insert into public.shops(id,name) values
 ('98100000-0000-4000-8000-000000000007','Sprint 3B Clean Cash Quality Shop');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('98200000-0000-4000-8000-000000000009','98100000-0000-4000-8000-000000000007','98000000-0000-4000-8000-000000000001','owner'),
 ('98200000-0000-4000-8000-000000000010','98100000-0000-4000-8000-000000000007','98000000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by)
values('98100000-0000-4000-8000-000000000007','98300000-0000-4000-8000-000000000007','98000000-0000-4000-8000-000000000002');
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('98400000-0000-4000-8000-000000000007','98100000-0000-4000-8000-000000000007')$$,
 'Owner opens an isolated clean-period quality fixture');
select lives_ok($$select public.record_opening_cash_float('98100000-0000-4000-8000-000000000007','98500000-0000-4000-8000-000000000007','98400000-0000-4000-8000-000000000007','700')$$,
 'clean-period fixture records its known opening cash basis');
select lives_ok($$select public.activate_shop_session('98400000-0000-4000-8000-000000000007')$$,
 'clean-period fixture activates through the canonical session lifecycle');
reset role;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select public.activate_stock_count_regime('98100000-0000-4000-8000-000000000007','98000000-0000-4000-8000-000000000001')$$,
 'isolated clean-period fixture activates the approved stock-count regime');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.begin_shop_closing_v2('98400000-0000-4000-8000-000000000007',3)$$,
 'Owner begins the canonical v2 close for a clean period');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is((public.stock_count_submit(jsonb_build_object('envelopeVersion',1,'operationId','98700000-0000-4000-8000-000000000012',
 'operationType','stock.count_submit','payloadVersion',1,'shopId','98100000-0000-4000-8000-000000000007',
 'actorId','98000000-0000-4000-8000-000000000002','actorMembershipId','98200000-0000-4000-8000-000000000010',
 'deviceId','98300000-0000-4000-8000-000000000007','localSequence',1,'shopSessionId','98400000-0000-4000-8000-000000000007',
 'clientCreatedAt',clock_timestamp(),'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
 'payload',jsonb_build_object('countId','98800000-0000-4000-8000-000000000012',
 'closingAttemptSeq',(public.list_count_scope('98100000-0000-4000-8000-000000000007','98400000-0000-4000-8000-000000000007')->'blindContext'->>'closingAttemptSeq')::integer,
 'blindContext',public.list_count_scope('98100000-0000-4000-8000-000000000007','98400000-0000-4000-8000-000000000007')->'blindContext',
 'localUnsyncedPhysicalCount',0,'lines','[]'::jsonb)))->>'code'),'stock_count_recorded',
 'Worker records the real empty-scope stock count');
select is((public.cash_count(jsonb_build_object('envelopeVersion',1,'operationId','98700000-0000-4000-8000-000000000013',
 'operationType','cash.count','payloadVersion',2,'shopId','98100000-0000-4000-8000-000000000007',
 'actorId','98000000-0000-4000-8000-000000000002','actorMembershipId','98200000-0000-4000-8000-000000000010',
 'deviceId','98300000-0000-4000-8000-000000000007','localSequence',2,'shopSessionId','98400000-0000-4000-8000-000000000007',
 'clientCreatedAt',clock_timestamp(),'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
 'payload',jsonb_build_object('countId','98800000-0000-4000-8000-000000000013','countedCents','700',
 'blindContext',public.get_cash_count_context('98100000-0000-4000-8000-000000000007','98400000-0000-4000-8000-000000000007'),
 'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))))->>'code'),
 'cash_counted','Worker records the actual cash count equal to the known basis');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.close_shop_session_v2('98400000-0000-4000-8000-000000000007',
 (select max(seq)::integer from public.shop_session_state_history where session_id='98400000-0000-4000-8000-000000000007' and to_state='closing'),
 '98800000-0000-4000-8000-000000000014','{"countId":"98800000-0000-4000-8000-000000000013"}'::jsonb)$$,
 'Owner completes the clean fixture through the canonical normal-close writer');
reset role;
select is((select mode||':'||cash_status||':'||stock_status from public.shop_session_closes where session_id='98400000-0000-4000-8000-000000000007'),
 'normal:satisfied:satisfied','clean-period fixture has a satisfied normal close fact');
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000007','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date))->>'quality','GOOD',
 'closed period with known basis, completed counts and no warnings is GOOD');
reset role;
select 'S3A_RUNTIME_NORMAL|'||public.owner_session_history_v1('98100000-0000-4000-8000-000000000006')::text;
reset role;

-- A second shop has a valid historical session on a different business date,
-- closed through the public lifecycle API with no count and an explicit,
-- integrity-checked exception evidence record. It has no cash basis.
insert into public.shops(id,name) values
 ('98100000-0000-4000-8000-000000000004','Sprint 3A Exception Shop');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('98200000-0000-4000-8000-000000000004','98100000-0000-4000-8000-000000000004','98000000-0000-4000-8000-000000000001','owner');
insert into public.devices(shop_id,id,first_seen_by)
values('98100000-0000-4000-8000-000000000004','98300000-0000-4000-8000-000000000004','98000000-0000-4000-8000-000000000001');
select set_config('avyl.session_lifecycle','trusted',true);
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
values('98400000-0000-4000-8000-000000000004','98100000-0000-4000-8000-000000000004','open',
  ((((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)-40)::timestamp+interval '10 hours') at time zone 'Africa/Johannesburg',
  '98000000-0000-4000-8000-000000000001',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)-40);
insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
values('98400000-0000-4000-8000-000000000004','98100000-0000-4000-8000-000000000004',1,null,'open',
  '98000000-0000-4000-8000-000000000001','owner',
  ((((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)-40)::timestamp+interval '10 hours') at time zone 'Africa/Johannesburg');
select set_config('avyl.session_lifecycle','untrusted',true);
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.record_opening_cash_float('98100000-0000-4000-8000-000000000004',
  '98500000-0000-4000-8000-000000000004','98400000-0000-4000-8000-000000000004','100')$$,
  'R2 test fixture begins with a valid known opening basis');
select lives_ok($$select public.activate_shop_session('98400000-0000-4000-8000-000000000004')$$,
  'historical fixture enters ACTIVE through the public lifecycle API');
select is((public.owner_record_operating_expense_v1(jsonb_build_object(
  'envelopeVersion',1,'operationId','98730000-0000-4000-8000-000000000004','operationType','expense.record',
  'payloadVersion',1,'shopId','98100000-0000-4000-8000-000000000004','actorId','98000000-0000-4000-8000-000000000001',
  'actorMembershipId','98200000-0000-4000-8000-000000000004','deviceId','98300000-0000-4000-8000-000000000004',
  'localSequence',1,'shopSessionId','98400000-0000-4000-8000-000000000004','clientCreatedAt',clock_timestamp(),
  'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('expenseId','98830000-0000-4000-8000-000000000004','categoryCode','utilities',
    'description','Synthetic R2 fixture','amountCents','1','paymentSource','till_cash')))->>'code'),
  'expense_recorded','known-basis anomaly fixture records a valid till expense through the canonical writer');
reset role;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select public.activate_stock_count_regime('98100000-0000-4000-8000-000000000004','98000000-0000-4000-8000-000000000001')$$,
  'service role activates the stock-count regime for the active historical exception fixture before closing');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.begin_shop_closing_v2('98400000-0000-4000-8000-000000000004',3)$$,
  'historical fixture enters canonical v2 CLOSING after regime activation');
reset role;
-- Test-only corruption is confined to this enclosing rollback transaction. It removes the generated
-- movement and basis after the valid write, so the report observes actual unknown basis plus R2 mismatch.
set local session_replication_role=replica;
delete from public.cash_movements where shop_id='98100000-0000-4000-8000-000000000004'
  and expense_id='98830000-0000-4000-8000-000000000004';
delete from public.cash_opening_floats where shop_id='98100000-0000-4000-8000-000000000004'
  and shop_session_id='98400000-0000-4000-8000-000000000004';
set local session_replication_role=origin;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000004','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)-40)->'reconciliation'->>'R2','MISMATCH',
  'source corruption fixture produces an actual R2 mismatch for the quality precedence test');
create temporary table historical_missing_items(items text[]);
insert into historical_missing_items
select array_agg(value order by value)
from jsonb_array_elements_text(public.get_session_close_prerequisites(
 '98100000-0000-4000-8000-000000000004','98400000-0000-4000-8000-000000000004')->'missingItems') as x(value);
select ok((select items @> array['cash_count_missing','stock_count_missing'] from historical_missing_items),
  'canonical exception fixture derives its missing count disclosures from the close prerequisite reader');
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.close_shop_session_with_exception('98400000-0000-4000-8000-000000000004',3,
  '98800000-0000-4000-8000-000000000009','device_or_system_failure',
  'Historical physical count unavailable in the isolated fixture',(select items from historical_missing_items))$$,
  'Owner closes the historical session through the canonical exception-close command');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is((public.owner_session_history_v1('98100000-0000-4000-8000-000000000004')->'items'->0->>'closeMode'),'exception',
  'session history labels a correctly evidenced exception close');
select is((public.owner_session_history_v1('98100000-0000-4000-8000-000000000004')->'items'->0->>'cashCloseStatus'),'missing_excepted',
  'exception close exposes its missing cash-count status');
select is((public.owner_session_history_v1('98100000-0000-4000-8000-000000000004')->'items'->0->>'missingCount'),'true',
  'closed exception without a count is explicitly marked missing');
select is(public.owner_session_history_v1('98100000-0000-4000-8000-000000000004')->'items'->0->>'countedCashCents',null,
  'missing count is SQL null rather than a fabricated zero');
select is(public.owner_session_history_v1('98100000-0000-4000-8000-000000000004')->'items'->0->>'basisSource','none',
  'session history exposes unknown cash basis explicitly');
select 'S3A_RUNTIME_EXCEPTION|'||jsonb_build_object(
 'sessionHistory',public.owner_session_history_v1('98100000-0000-4000-8000-000000000004'),
 'lastVerifiedCash',public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000004'),
 'cashReport',public.owner_report_cash_v2('98100000-0000-4000-8000-000000000004','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)-40))::text;
select is((public.owner_last_verified_cash_v1('98100000-0000-4000-8000-000000000004')->>'availability'),'NO_VERIFIED_CASH',
  'exception closure without a count cannot become verified cash');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000004','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)-40)
  ->'qualityDisclosure'->>'missingCountSessions','1',
  'historical cash report discloses one missing count');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000004','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)-40)
  ->'qualityDisclosure'->>'exceptionCloses','1',
  'historical cash report discloses the exception close');
select is(public.owner_report_cash_v2('98100000-0000-4000-8000-000000000004','DAY',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)-40)->>'quality','UNKNOWN',
  'unknown cash basis remains UNKNOWN despite an exception-close warning');
select lives_ok($$select public.open_shop_session('98400000-0000-4000-8000-000000000003',
  '98100000-0000-4000-8000-000000000004')$$,'current-period session opens after the historical close');
select lives_ok($$select public.activate_shop_session('98400000-0000-4000-8000-000000000003')$$,
  'current-period session activates through the public lifecycle API');
select is(jsonb_array_length(public.owner_session_history_v1('98100000-0000-4000-8000-000000000004')->'items'),2,
  'session history spans current and prior business dates');
select is(public.owner_session_history_v1('98100000-0000-4000-8000-000000000004')->'items'->0->>'businessDate',((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)::text,
  'session history sorts the current business date first');
select is(public.owner_session_history_v1('98100000-0000-4000-8000-000000000004')->'items'->1->>'businessDate',(((transaction_timestamp() AT TIME ZONE 'Africa/Johannesburg')::date)-40)::text,
  'session history retains the prior business date');
select is(public.owner_session_history_v1('98100000-0000-4000-8000-000000000004')->'items'->0->>'basisSource','none',
  'current session with no usable cash anchor remains unknown rather than zero');
reset role;

update public.shop_memberships set revoked_at=now() where id='98200000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_credit_customers_page_v1('98100000-0000-4000-8000-000000000001')$$,
  '42501','not_authorized','revoked Owner membership cannot read customer credit');
select throws_ok($$select public.owner_record_operating_expense_v1((select envelope from s3b_owner_expense_envelope))$$,
  '42501','not_authorized','revoked Owner membership cannot record operating expenses');
reset role;

select * from finish();
rollback;
