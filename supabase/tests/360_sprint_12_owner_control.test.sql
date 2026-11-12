begin;
select no_plan();

select has_table('public','owner_cash_variance_reviews','cash review history exists');
select has_table('public','owner_cash_variance_review_commands','cash review command ledger exists');
select has_table('public','worker_sync_checkin_heads','Worker freshness uses latest-head storage');
select ok((select bool_and(relrowsecurity) from pg_class where oid in (
  'public.owner_cash_variance_reviews'::regclass,
  'public.owner_cash_variance_review_commands'::regclass,
  'public.worker_sync_checkin_heads'::regclass
)),'all Sprint 12 control tables enable RLS');
select ok(not exists(select 1 from unnest(array[
  'public.owner_cash_variance_reviews'::regclass,
  'public.owner_cash_variance_review_commands'::regclass,
  'public.worker_sync_checkin_heads'::regclass
]) t(relid) cross join unnest(array['anon','authenticated','service_role']) r(role_name)
  cross join unnest(array['select','insert','update','delete','truncate']) p(privilege_name)
  where has_table_privilege(r.role_name,t.relid,p.privilege_name)),
  'API roles have no direct control-table privileges');
select ok(exists(select 1 from pg_trigger where tgrelid='public.owner_cash_variance_reviews'::regclass and tgname='owner_cash_variance_reviews_immutable')
  and exists(select 1 from pg_trigger where tgrelid='public.owner_cash_variance_reviews'::regclass and tgname='owner_cash_variance_reviews_no_truncate')
  and exists(select 1 from pg_trigger where tgrelid='public.owner_cash_variance_review_commands'::regclass and tgname='owner_cash_variance_review_commands_immutable'),
  'review rows and command outcomes are protected as immutable history');
select ok((select array_agg(a.attname::text order by k.ord)=array['shop_id','device_id']
  from pg_constraint c cross join unnest(c.conkey) with ordinality k(attnum,ord)
  join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum
  where c.conrelid='public.worker_sync_checkin_heads'::regclass and c.contype='p'),
  'check-in lane identity is exactly (shop, device)');
select ok(exists(select 1 from pg_constraint where conrelid='public.owner_cash_variance_reviews'::regclass and contype='f'
  and confrelid='public.cash_counts'::regclass and pg_get_constraintdef(oid) like 'FOREIGN KEY (shop_id, cash_count_id, shop_session_id, closing_attempt_seq)%'),
  'each review is bound to shop, canonical count, session and closing attempt');
select ok(exists(select 1 from pg_constraint where conrelid='public.owner_cash_variance_reviews'::regclass and contype='f'
  and confrelid='public.shop_memberships'::regclass and pg_get_constraintdef(oid) like 'FOREIGN KEY (actor_membership_id, shop_id, actor_user_id)%'),
  'review provenance is tied to its canonical membership and actor');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid)'::regprocedure),
  'cash review RPC is SECURITY DEFINER with fixed empty search_path');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.worker_sync_check_in(uuid,uuid,bigint,uuid,text,integer,text)'::regprocedure),
  'Worker check-in RPC is SECURITY DEFINER with fixed empty search_path');
select ok(has_function_privilege('authenticated','public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid)','execute')
  and not has_function_privilege('anon','public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid)','execute')
  and not has_function_privilege('service_role','public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid)','execute'),
  'cash review RPC is authenticated-only');
select ok(has_function_privilege('authenticated','public.worker_sync_check_in(uuid,uuid,bigint,uuid,text,integer,text)','execute')
  and not has_function_privilege('anon','public.worker_sync_check_in(uuid,uuid,bigint,uuid,text,integer,text)','execute')
  and not has_function_privilege('service_role','public.worker_sync_check_in(uuid,uuid,bigint,uuid,text,integer,text)','execute'),
  'Worker check-in RPC is authenticated-only');
select ok((select pg_get_function_arguments('public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid)'::regprocedure)
  not ilike '%expected_cash%' and pg_get_function_arguments('public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid)'::regprocedure)
  not ilike '%variance_cents%' and pg_get_function_arguments('public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid)'::regprocedure)
  not ilike '%actual_cash%'),'cash review RPC accepts identities and disposition, never accounting amounts');
select ok((select prosrc !~* 'shop_sessions[^;]*for[[:space:]]+(no[[:space:]]+key[[:space:]]+)?(update|share|key[[:space:]]+share)' from pg_proc
  where oid='public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid)'::regprocedure),
  'cash review validates session identity without acquiring any shop-session row lock');
select ok((select prosrc ilike '%clock_timestamp%' and prosrc ilike '%pg_advisory_xact_lock%'
  from pg_proc where oid='public.worker_sync_check_in(uuid,uuid,bigint,uuid,text,integer,text)'::regprocedure),
  'check-in orders replacements under its lane lock using server receipt time');
select ok(not exists(select 1 from pg_proc p where p.oid in (
  'private.begin_operation(jsonb,text)'::regprocedure,
  'private.offline_operation_eligible(text,integer,jsonb)'::regprocedure,
  'private.authorized_session_actor(uuid)'::regprocedure,
  'public.cash_count(jsonb)'::regprocedure,
  'public.close_shop_session_v2(uuid,integer,uuid,jsonb)'::regprocedure,
  'private.transition_shop_session(uuid,uuid,public.shop_session_state,public.shop_session_state,uuid,public.shop_role)'::regprocedure
) and pg_get_functiondef(p.oid) ilike '%worker_sync_checkin_heads%'),
  'freshness state is not an input to operation, session, count or close authority');
select ok((select pg_get_functiondef('private.cash_variance_review_state(uuid,uuid)'::regprocedure)
  ilike '%REVIEWED%closed%' and pg_get_functiondef('private.cash_variance_review_state(uuid,uuid)'::regprocedure)
  ilike '%REOPENED%open%'),'review state exposes REVIEWED closed and REOPENED open attention semantics');
select is(private.cash_variance_review_rejection(0::bigint),'not_a_discrepancy','zero canonical variance cannot enter review lifecycle');
select is(private.cash_variance_review_rejection(null::bigint),'no_expected_basis','unknown canonical variance cannot enter review lifecycle');
select is(private.cash_variance_review_rejection(-1::bigint),null::text,'only non-zero known variance passes reviewability guard');
select ok((select pg_get_functiondef('public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid)'::regprocedure)
  ilike '%cash_variance_review_rejection%'),'Owner review command enforces the tested canonical variance guard');
select ok((select pg_get_functiondef('public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid)'::regprocedure)
  not ilike '%closing_attempt_status%'),'review eligibility is the effective canonical count, not its attempt state (aborted counts stay reviewable; behaviour proven in cash-concurrency)');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.get_cash_variance_review_state(uuid,uuid)'::regprocedure),
  'review state read is SECURITY DEFINER with fixed empty search_path');
select ok(not has_function_privilege('authenticated','private.cash_variance_review_state(uuid,uuid)','execute')
  and not has_function_privilege('anon','private.cash_variance_review_state(uuid,uuid)','execute')
  and not has_function_privilege('authenticated','private.cash_variance_review_rejection(bigint)','execute')
  and not has_function_privilege('anon','private.cash_variance_review_rejection(bigint)','execute'),
  'review private helpers are not callable by API roles');
select is(array(select p.proname::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','private') and p.prokind='f' and p.prosrc ilike '%worker_sync_checkin_heads%' order by 1),
  array['owner_attention_page','owner_freshness_summary','owner_possible_unsynced','worker_sync_check_in'],
  'Worker check-in writer and Owner freshness/possible-unsynced reads name the freshness head table');
select is(array(select p.proname::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','private') and p.prokind='f' and p.prosrc ilike '%owner_cash_variance_reviews%' order by 1),
  -- owner_financial_position_v1 (Sprint 4C) lists the review history table among its read sources.
  array['cash_variance_review_state','owner_activity_feed_v2','owner_activity_page','owner_attention_page','owner_financial_position_v1','review_cash_variance'],
  'review command, state helper, and Owner reads name the review history table');

select ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','private') and p.prokind='f'
    and p.proname in ('review_cash_variance','cash_variance_review_state','get_cash_variance_review_state')
    and p.prosrc ~* '(insert[[:space:]]+into|update|delete[[:space:]]+from)[[:space:]]+public\.(cash_|bank_|shop_session|expenses|sales|sale_|inventory_|purchase)'),
  'review and review-state functions write no accounting, deposit, close or movement table');

select * from finish();
rollback;
