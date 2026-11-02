begin;
select no_plan();

select ok(to_regprocedure('public.resume_shop_trading(uuid,integer)') is not null,
  'attempt-aware Resume RPC exists');
select ok(to_regprocedure('public.resume_shop_trading(uuid)') is null,
  'unsafe one-argument Resume RPC is absent');
select ok(has_function_privilege('authenticated','public.resume_shop_trading(uuid,integer)','execute')
  and not has_function_privilege('anon','public.resume_shop_trading(uuid,integer)','execute')
  and not has_function_privilege('service_role','public.resume_shop_trading(uuid,integer)','execute'),
  'Resume is callable by authenticated sessions only');
select ok(not has_function_privilege('authenticated','private.transition_shop_session(uuid,uuid,public.shop_session_state,public.shop_session_state,uuid,public.shop_role)','execute')
  and not has_function_privilege('anon','private.transition_shop_session(uuid,uuid,public.shop_session_state,public.shop_session_state,uuid,public.shop_role)','execute'),
  'private session transition remains inaccessible');
select ok(position('avyl.resume_expected_attempt' in pg_get_functiondef('private.transition_shop_session(uuid,uuid,public.shop_session_state,public.shop_session_state,uuid,public.shop_role)'::regprocedure))>0
  and position('attempt_stale' in pg_get_functiondef('private.transition_shop_session(uuid,uuid,public.shop_session_state,public.shop_session_state,uuid,public.shop_role)'::regprocedure))>0
  and position('closing_attempt_required' in pg_get_functiondef('private.transition_shop_session(uuid,uuid,public.shop_session_state,public.shop_session_state,uuid,public.shop_role)'::regprocedure))>0,
  'transition guard requires the expected attempt and rejects stale attempts');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.owner_closing_context(uuid,uuid)'::regprocedure)
  and (select prosecdef and provolatile='s' and proconfig @> array['search_path=""'] from pg_proc where oid='public.owner_cash_variance_subject(uuid,uuid)'::regprocedure),
  'new Owner reads are stable SECURITY DEFINER functions with an empty search_path');
select ok(has_function_privilege('authenticated','public.owner_closing_context(uuid,uuid)','execute')
  and has_function_privilege('authenticated','public.owner_cash_variance_subject(uuid,uuid)','execute')
  and not has_function_privilege('anon','public.owner_closing_context(uuid,uuid)','execute')
  and not has_function_privilege('service_role','public.owner_closing_context(uuid,uuid)','execute')
  and not has_function_privilege('service_role','public.owner_cash_variance_subject(uuid,uuid)','execute'),
  'new Owner reads are authenticated-only');
select ok(position('actor_user_id' in pg_get_functiondef('public.owner_cash_variance_subject(uuid,uuid)'::regprocedure))=0,
  'cash subject read never selects actor identity');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('98000000-0000-4000-8000-000000000001','authenticated','authenticated','controls-owner@example.test','',now(),'{}','{}'),
 ('98000000-0000-4000-8000-000000000002','authenticated','authenticated','controls-worker@example.test','',now(),'{}','{}'),
 ('98000000-0000-4000-8000-000000000003','authenticated','authenticated','controls-foreign@example.test','',now(),'{}','{}'),
 ('98000000-0000-4000-8000-000000000004','authenticated','authenticated','controls-revoked-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('98100000-0000-4000-8000-000000000001','Controls Shop'),
 ('98100000-0000-4000-8000-000000000002','Foreign Controls Shop');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('98200000-0000-4000-8000-000000000001','98100000-0000-4000-8000-000000000001','98000000-0000-4000-8000-000000000001','owner'),
 ('98200000-0000-4000-8000-000000000002','98100000-0000-4000-8000-000000000001','98000000-0000-4000-8000-000000000002','worker'),
 ('98200000-0000-4000-8000-000000000003','98100000-0000-4000-8000-000000000002','98000000-0000-4000-8000-000000000003','owner'),
 ('98200000-0000-4000-8000-000000000004','98100000-0000-4000-8000-000000000001','98000000-0000-4000-8000-000000000004','owner');
update public.shop_memberships set revoked_at=now() where id='98200000-0000-4000-8000-000000000004';

set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('98300000-0000-4000-8000-000000000001','98100000-0000-4000-8000-000000000001')$$,'Owner opens a test session');
select lives_ok($$select public.activate_shop_session('98300000-0000-4000-8000-000000000001')$$,'Owner activates the test session');
create temporary table s12_3_active_before as
  select count(*) as history_count,(select state::text from public.shop_sessions where id='98300000-0000-4000-8000-000000000001') as state
  from public.shop_session_state_history where session_id='98300000-0000-4000-8000-000000000001';
select throws_ok($$select public.resume_shop_trading('98300000-0000-4000-8000-000000000001',null)$$,'22023','invalid_resume_command','NULL attempt is an invalid Resume command');
select throws_ok($$select public.resume_shop_trading('98300000-0000-4000-8000-000000000001',0)$$,'22023','invalid_resume_command','zero attempt is an invalid Resume command');
select throws_ok($$select public.resume_shop_trading('98300000-0000-4000-8000-000000000001',3)$$,'P0001','illegal_transition','ACTIVE session cannot be resumed');
select is((select state::text from public.shop_sessions where id='98300000-0000-4000-8000-000000000001'),'active','invalid and illegal Resume commands leave ACTIVE state unchanged');
select is((select count(*) from public.shop_session_state_history where session_id='98300000-0000-4000-8000-000000000001'),(select history_count from s12_3_active_before),'invalid and illegal Resume commands write no history');
select lives_ok($$select public.begin_shop_closing('98300000-0000-4000-8000-000000000001')$$,'session enters first closing attempt');
create temporary table s12_3_context as
  select public.owner_closing_context('98100000-0000-4000-8000-000000000001','98300000-0000-4000-8000-000000000001') as value;
select is((select value->>'state' from s12_3_context),'closing','closing context reports canonical state');
select is((select value->>'closingAttemptSeq' from s12_3_context),'3','closing context returns the sequence of the closing history row');
select ok((select value ?& array['asOf','sessionId','state','closingAttemptSeq','closingStartedAt'] and value - array['asOf','sessionId','state','closingAttemptSeq','closingStartedAt']='{}'::jsonb from s12_3_context),
  'closing context contains exactly the frozen fields');
select lives_ok($$select public.resume_shop_trading('98300000-0000-4000-8000-000000000001',3)$$,'Resume with the reviewed attempt succeeds');
select lives_ok($$select public.begin_shop_closing('98300000-0000-4000-8000-000000000001')$$,'a later closing attempt begins');
reset role;
create temporary table s12_3_before as
  select count(*) as history_count,(select state::text from public.shop_sessions where id='98300000-0000-4000-8000-000000000001') as state,
    (select count(*) from public.cash_counts where shop_id='98100000-0000-4000-8000-000000000001') as cash_count_count,
    (select count(*) from public.bank_deposits where shop_id='98100000-0000-4000-8000-000000000001') as deposit_count
  from public.shop_session_state_history where session_id='98300000-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok($$select public.resume_shop_trading('98300000-0000-4000-8000-000000000001',3)$$,'P0001','attempt_stale','old attempt cannot resume the next closing attempt');
reset role;
select is((select state::text from public.shop_sessions where id='98300000-0000-4000-8000-000000000001'),'closing','stale Resume leaves session state unchanged');
select is((select count(*) from public.shop_session_state_history where session_id='98300000-0000-4000-8000-000000000001'),(select history_count from s12_3_before),'stale Resume inserts no history row');
select is((select count(*) from public.cash_counts where shop_id='98100000-0000-4000-8000-000000000001'),(select cash_count_count from s12_3_before),'stale Resume does not change cash counts');
select is((select count(*) from public.bank_deposits where shop_id='98100000-0000-4000-8000-000000000001'),(select deposit_count from s12_3_before),'stale Resume does not change deposits');
select throws_ok($$select private.transition_shop_session('98300000-0000-4000-8000-000000000001','98100000-0000-4000-8000-000000000001','closing','active','98000000-0000-4000-8000-000000000001','owner')$$,'P0001','closing_attempt_required','direct closing-to-active transition without bound attempt fails closed');
select is((select count(*) from public.shop_session_state_history where session_id='98300000-0000-4000-8000-000000000001'),(select history_count from s12_3_before),'missing-attempt transition writes no history');
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000004',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000004","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.resume_shop_trading('98300000-0000-4000-8000-000000000001',5)$$,'42501','not_authorized','revoked Owner cannot resume a live attempt');
reset role;
select is((select state::text from public.shop_sessions where id='98300000-0000-4000-8000-000000000001'),'closing','revoked Owner Resume leaves session unchanged');
select is((select count(*) from public.shop_session_state_history where session_id='98300000-0000-4000-8000-000000000001'),(select history_count from s12_3_before),'revoked Owner Resume writes no history');
set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.resume_shop_trading('98300000-0000-4000-8000-000000000001',5)$$,'correct N+1 attempt succeeds after stale N is rejected');
reset role;
select is((select state::text from public.shop_sessions where id='98300000-0000-4000-8000-000000000001'),'active','N+1 positive control transitions to ACTIVE');
select ok(exists(select 1 from public.shop_session_state_history where session_id='98300000-0000-4000-8000-000000000001' and seq=6 and from_state='closing' and to_state='active' and changed_by='98000000-0000-4000-8000-000000000001' and actor_role='owner'),'N+1 positive control writes the authenticated Owner transition row');
set local role authenticated;
select lives_ok($$select public.begin_shop_closing('98300000-0000-4000-8000-000000000001')$$,'session enters third closing attempt');
select lives_ok($$select public.close_shop_session('98300000-0000-4000-8000-000000000001')$$,'Owner closes the test session');
reset role;
create temporary table s12_3_closed_before as
  select count(*) as history_count from public.shop_session_state_history where session_id='98300000-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok($$select public.resume_shop_trading('98300000-0000-4000-8000-000000000001',7)$$,'P0001','illegal_transition','CLOSED session cannot be resumed');
reset role;
select is((select state::text from public.shop_sessions where id='98300000-0000-4000-8000-000000000001'),'closed','illegal Resume leaves CLOSED state unchanged');
select is((select count(*) from public.shop_session_state_history where session_id='98300000-0000-4000-8000-000000000001'),(select history_count from s12_3_closed_before),'illegal Resume on CLOSED writes no history');
set local role authenticated;
select throws_ok($$select public.owner_cash_variance_subject('98100000-0000-4000-8000-000000000001','98400000-0000-4000-8000-000000000001')$$,'P0002','subject_not_found','unknown and foreign count IDs under the caller shop share one result');
select throws_ok($$select public.owner_closing_context('98100000-0000-4000-8000-000000000002','98300000-0000-4000-8000-000000000001')$$,'42501','not_authorized','Owner cannot read another shop closing context');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','98000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"98000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.resume_shop_trading('98300000-0000-4000-8000-000000000001',1)$$,'42501','not_authorized','Worker cannot infer or cancel a closing attempt');
select throws_ok($$select public.owner_cash_variance_subject('98100000-0000-4000-8000-000000000001','98400000-0000-4000-8000-000000000001')$$,'42501','not_authorized','Worker cannot read a cash subject');
reset role;

select * from finish();
rollback;
