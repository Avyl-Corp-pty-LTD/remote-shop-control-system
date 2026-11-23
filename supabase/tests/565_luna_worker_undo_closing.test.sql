begin;
select no_plan();

-- Users: owner, two workers, one outsider worker of another shop.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('56500000-0000-4000-8000-000000000001','authenticated','authenticated','undo-owner@test.invalid','',now(),'{}','{}'),
 ('56500000-0000-4000-8000-000000000002','authenticated','authenticated','undo-worker@test.invalid','',now(),'{}','{}'),
 ('56500000-0000-4000-8000-000000000003','authenticated','authenticated','undo-worker2@test.invalid','',now(),'{}','{}'),
 ('56500000-0000-4000-8000-000000000004','authenticated','authenticated','undo-outsider@test.invalid','',now(),'{}','{}');

-- Shops: S1 basic flow, S2 stock count, S3 cash count, S4 custody, S5 unresolved operation, S6 closed, S7 outsider's shop.
insert into public.shops(id,name)
 select ('565' || n || '0000-0000-4000-8000-000000000001')::uuid, 'Undo closing fixture ' || n from generate_series(1,7) n;
insert into public.shop_memberships(id,shop_id,user_id,role)
 select ('565' || n || '1000-0000-4000-8000-000000000001')::uuid, ('565' || n || '0000-0000-4000-8000-000000000001')::uuid,
        '56500000-0000-4000-8000-000000000001','owner' from generate_series(1,6) n;
insert into public.shop_memberships(id,shop_id,user_id,role)
 select ('565' || n || '1000-0000-4000-8000-000000000002')::uuid, ('565' || n || '0000-0000-4000-8000-000000000001')::uuid,
        '56500000-0000-4000-8000-000000000002','worker' from generate_series(1,6) n;
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('56511000-0000-4000-8000-000000000003','56510000-0000-4000-8000-000000000001','56500000-0000-4000-8000-000000000003','worker'),
 ('56571000-0000-4000-8000-000000000001','56570000-0000-4000-8000-000000000001','56500000-0000-4000-8000-000000000004','worker');
insert into public.devices(shop_id,id,first_seen_by)
 select ('565' || n || '0000-0000-4000-8000-000000000001')::uuid, ('565' || n || '3000-0000-4000-8000-000000000001')::uuid,
        '56500000-0000-4000-8000-000000000002' from generate_series(1,6) n;

create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
revoke all on function pg_temp.act(uuid) from public;
grant execute on function pg_temp.act(uuid) to authenticated;
create function pg_temp.sid(n integer) returns uuid language sql immutable as $$ select ('565' || n || '0000-0000-4000-8000-000000000001')::uuid $$;
create function pg_temp.sess(n integer) returns uuid language sql immutable as $$ select ('565' || n || '4000-0000-4000-8000-000000000001')::uuid $$;
create function pg_temp.env(n integer, op uuid, typ text, ver integer, seq bigint, payload jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',typ,'payloadVersion',ver,
    'shopId',pg_temp.sid(n),'actorId','56500000-0000-4000-8000-000000000002',
    'actorMembershipId',('565' || n || '1000-0000-4000-8000-000000000002')::uuid,
    'deviceId',('565' || n || '3000-0000-4000-8000-000000000001')::uuid,'localSequence',seq,'shopSessionId',pg_temp.sess(n),
    'clientCreatedAt','2026-10-13T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;

revoke all on function pg_temp.sid(integer), pg_temp.sess(integer), pg_temp.env(integer,uuid,text,integer,bigint,jsonb) from public;
grant execute on function pg_temp.sid(integer), pg_temp.sess(integer), pg_temp.env(integer,uuid,text,integer,bigint,jsonb) to authenticated;

-- S6 is closed through the legacy path before the deployment gate exists, so it is a genuine CLOSED session.
set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session(pg_temp.sess(6),pg_temp.sid(6))$$,'S6 opens');
select lives_ok($$select public.activate_shop_session(pg_temp.sess(6))$$,'S6 activates');
select lives_ok($$select public.begin_shop_closing(pg_temp.sess(6))$$,'S6 begins closing');
select lives_ok($$select public.close_shop_session(pg_temp.sess(6))$$,'S6 completes closing');
reset role;

-- The closing regime is active for the other shops, as in production.
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select public.enable_closing_regime_activation('undo-closing-test-v1','56500000-0000-4000-8000-000000000001')$$,'gate enabled');
select lives_ok($$select public.activate_stock_count_regime('56510000-0000-4000-8000-000000000001','56500000-0000-4000-8000-000000000001')$$,'regime activated for S1');
select lives_ok($$select public.activate_stock_count_regime('56520000-0000-4000-8000-000000000001','56500000-0000-4000-8000-000000000001')$$,'regime activated for S2');
select lives_ok($$select public.activate_stock_count_regime('56530000-0000-4000-8000-000000000001','56500000-0000-4000-8000-000000000001')$$,'regime activated for S3');
select lives_ok($$select public.activate_stock_count_regime('56540000-0000-4000-8000-000000000001','56500000-0000-4000-8000-000000000001')$$,'regime activated for S4');
select lives_ok($$select public.activate_stock_count_regime('56550000-0000-4000-8000-000000000001','56500000-0000-4000-8000-000000000001')$$,'regime activated for S5');
reset role;

-- Every shop S1..S5 opens, activates and starts closing (blind contract 3).
set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000001');
select lives_ok(format($$select public.open_shop_session(%L,%L)$$,pg_temp.sess(n),pg_temp.sid(n)),'S'||n||' opens') from generate_series(1,5) n;
reset role;

-- S5: a custody request sent before the session is trading is parked for attention: an unresolved operation.
set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000002');
create temporary table s5_early(result jsonb);
insert into s5_early select public.cash_deposit_command(pg_temp.env(5,'56580000-0000-4000-8000-000000000005','cash_deposit.request',1,1,
  jsonb_build_object('requestId','56598000-0000-4000-8000-000000000005','amountCents','500')));
reset role;
select is((select result->>'state' from s5_early),'needs_attention','S5: a request sent too early is parked for attention, not accepted');

set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000001');
select lives_ok(format($$select public.activate_shop_session(%L)$$,pg_temp.sess(n)),'S'||n||' activates') from generate_series(1,5) n;
reset role;

set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000001');
select lives_ok(format($$select public.begin_shop_closing_v2(%L,3)$$,pg_temp.sess(n)),'S'||n||' starts closing') from generate_series(1,5) n;
reset role;

-- ===== S1: eligibility, authorization, stale attempt, undo, replay, re-close =====
set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000002');
select is((public.worker_closing_status_v1(pg_temp.sess(1))->>'canUndo')::boolean,true,'S1: a fresh closing can be undone');
select is((public.worker_closing_status_v1(pg_temp.sess(1))->>'closingAttemptSeq')::integer,3,'S1: status reports the live attempt');
select is(public.worker_closing_status_v1(pg_temp.sess(1))->>'state','closing','S1: status reports closing');

select pg_temp.act('56500000-0000-4000-8000-000000000004');
select throws_ok($$select public.worker_closing_status_v1(pg_temp.sess(1))$$,'42501','not_authorized','a Worker of another shop cannot read this closing status');
select throws_ok($$select public.worker_undo_closing_v1(pg_temp.sess(1),3)$$,'42501','not_authorized','a Worker of another shop cannot undo this closing');
select set_config('request.jwt.claims','{}',true);
select set_config('request.jwt.claim.sub','',true);
select throws_ok($$select public.worker_undo_closing_v1(pg_temp.sess(1),3)$$,'42501','not_authorized','an unauthenticated caller cannot undo');
select throws_ok($$select public.worker_undo_closing_v1('56500000-0000-4000-8000-0000000000ff',3)$$,'42501','not_authorized','an unknown session leaks nothing');

select pg_temp.act('56500000-0000-4000-8000-000000000002');
select throws_ok($$select public.worker_undo_closing_v1(pg_temp.sess(1),null)$$,'22023','invalid_undo_command','a missing attempt is an invalid command');
select throws_ok($$select public.worker_undo_closing_v1(pg_temp.sess(1),0)$$,'22023','invalid_undo_command','attempt zero is an invalid command');
select throws_ok($$select public.worker_undo_closing_v1(pg_temp.sess(1),2)$$,'P0001','attempt_stale','a stale attempt number cannot undo the live attempt');
select is((select state::text from public.shop_sessions where id=pg_temp.sess(1)),'closing','S1: refusals leave the session closing');

create temporary table s1_undo(result jsonb);
insert into s1_undo select public.worker_undo_closing_v1(pg_temp.sess(1),3);
select is((select result->>'result' from s1_undo),'undone','S1: a Worker undoes an accidental closing');
select is((select result->>'state' from s1_undo),'active','S1: the server reports the session ACTIVE');
reset role;
select is((select state::text from public.shop_sessions where id=pg_temp.sess(1)),'active','S1: the session is ACTIVE in the authoritative table');
select is((select from_state::text||'>'||to_state::text||':'||actor_role::text||':'||changed_by::text from public.shop_session_state_history
  where session_id=pg_temp.sess(1) order by seq desc limit 1),'closing>active:worker:56500000-0000-4000-8000-000000000002','S1: immutable history records the Worker actor and role');
select is((select count(*)::integer from public.shop_session_state_history where session_id=pg_temp.sess(1) and to_state='closing'),1,'S1: the closing history is kept, not deleted');

set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000002');
select is((public.worker_undo_closing_v1(pg_temp.sess(1),3))->>'result','replayed','S1: an exact replay returns the same confirmed result');
reset role;
select is((select count(*)::integer from public.shop_session_state_history where session_id=pg_temp.sess(1)),4,'S1: a replay adds no second transition');
set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000003');
select throws_ok($$select public.worker_undo_closing_v1(pg_temp.sess(1),3)$$,'P0001','illegal_transition','another actor is not served a replay of this Worker''s undo');
select is(public.worker_closing_status_v1(pg_temp.sess(1))->>'refusalCode','not_closing','S1: status of an ACTIVE session says it is not closing');

-- A new closing attempt gets a new number; the old number is stale.
select pg_temp.act('56500000-0000-4000-8000-000000000001');
select lives_ok($$select public.begin_shop_closing_v2(pg_temp.sess(1),3)$$,'S1: closing can be started again');
select pg_temp.act('56500000-0000-4000-8000-000000000002');
select throws_ok($$select public.worker_undo_closing_v1(pg_temp.sess(1),3)$$,'P0001','attempt_stale','S1: the first attempt''s number cannot undo the second attempt');
select pg_temp.act('56500000-0000-4000-8000-000000000001');
select is((public.worker_undo_closing_v1(pg_temp.sess(1),5))->>'result','undone','S1: an Owner may also use the checked undo');
reset role;
select is((select actor_role::text from public.shop_session_state_history where session_id=pg_temp.sess(1) order by seq desc limit 1),'owner','S1: the Owner undo is recorded with the Owner role');

-- ===== S2: an accepted stock count blocks undo and is preserved =====
set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000002');
create temporary table s2_scope(result jsonb);
insert into s2_scope select public.list_count_scope(pg_temp.sid(2),pg_temp.sess(2));
create temporary table s2_count(result jsonb);
insert into s2_count select public.stock_count_submit(pg_temp.env(2,'56580000-0000-4000-8000-000000000002','stock.count_submit',1,1,
  jsonb_build_object('countId','56590000-0000-4000-8000-000000000002','closingAttemptSeq',((select result->'blindContext' from s2_scope)->>'closingAttemptSeq')::integer,
  'blindContext',(select result->'blindContext' from s2_scope),'localUnsyncedPhysicalCount',0,'lines','[]'::jsonb)));
select is((select result->>'state' from s2_count),'accepted','S2: the stock count is accepted');
select is(public.worker_closing_status_v1(pg_temp.sess(2))->>'refusalCode','closing_has_stock_count','S2: status explains the stock count blocks undo');
select throws_ok($$select public.worker_undo_closing_v1(pg_temp.sess(2),3)$$,'P0001','closing_has_stock_count','S2: undo is refused after an accepted stock count');
reset role;
select is((select state::text from public.shop_sessions where id=pg_temp.sess(2)),'closing','S2: the session stays closing');
select is((select count(*)::integer from public.stock_counts where shop_session_id=pg_temp.sess(2)),1,'S2: the accepted count is untouched');

-- ===== S3: an accepted cash count blocks undo =====
set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000002');
create temporary table s3_ctx(result jsonb);
insert into s3_ctx select public.get_cash_count_context(pg_temp.sid(3),pg_temp.sess(3));
create temporary table s3_count(result jsonb);
insert into s3_count select public.cash_count(pg_temp.env(3,'56580000-0000-4000-8000-000000000003','cash.count',2,1,
  jsonb_build_object('countId','56590000-0000-4000-8000-000000000003','countedCents','0','blindContext',(select result from s3_ctx),
  'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))));
select is((select result->>'state' from s3_count),'accepted','S3: the cash count is accepted');
select is(public.worker_closing_status_v1(pg_temp.sess(3))->>'refusalCode','closing_has_cash_count','S3: status explains the cash count blocks undo');
select throws_ok($$select public.worker_undo_closing_v1(pg_temp.sess(3),3)$$,'P0001','closing_has_cash_count','S3: undo is refused after an accepted cash count');
reset role;
select is((select count(*)::integer from public.cash_counts where shop_session_id=pg_temp.sess(3)),1,'S3: the accepted cash count is untouched');
select is((select count(*)::integer from public.cash_movements where shop_id=pg_temp.sid(3)),0,'S3: no cash movement was created or removed');

-- ===== S4: custody blocks undo until the request is cancelled =====
set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000002');
select is(public.cash_deposit_command(pg_temp.env(4,'56580000-0000-4000-8000-000000000004','cash_deposit.request',1,1,
  jsonb_build_object('requestId','56598000-0000-4000-8000-000000000004','amountCents','500')))->>'code','deposit_requested','S4: a deposit is requested');
select is(public.worker_closing_status_v1(pg_temp.sess(4))->>'refusalCode','closing_has_custody','S4: status explains the open custody request blocks undo');
select throws_ok($$select public.worker_undo_closing_v1(pg_temp.sess(4),3)$$,'P0001','closing_has_custody','S4: undo is refused while custody is pending');
select is(public.cash_deposit_command(pg_temp.env(4,'56580000-0000-4000-8000-000000000044','cash_deposit.cancel',1,2,
  jsonb_build_object('requestId','56598000-0000-4000-8000-000000000004','reason','cancelled before handover')))->>'state','accepted','S4: the request is cancelled before handover');
select is((public.worker_undo_closing_v1(pg_temp.sess(4),3))->>'result','undone','S4: after cancellation the closing can be undone');
reset role;
select is((select count(*)::integer from public.cash_deposit_events where request_id='56598000-0000-4000-8000-000000000004'),2,'S4: the custody history is kept');
select is((select count(*)::integer from public.bank_deposits where shop_id=pg_temp.sid(4)),0,'S4: no deposit was recorded');

-- ===== S5: an unresolved operation blocks undo =====
set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000002');
select is(public.worker_closing_status_v1(pg_temp.sess(5))->>'refusalCode','closing_has_unresolved_operations','S5: status explains the unresolved operation blocks undo');
select throws_ok($$select public.worker_undo_closing_v1(pg_temp.sess(5),3)$$,'P0001','closing_has_unresolved_operations','S5: undo is refused while an operation is unresolved');
reset role;

-- ===== S6: a completed closing can never be undone =====
set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000002');
select is(public.worker_closing_status_v1(pg_temp.sess(6))->>'refusalCode','closing_completed','S6: status of a closed session says closing is completed');
select throws_ok($$select public.worker_undo_closing_v1(pg_temp.sess(6),3)$$,'P0001','closing_completed','S6: undo is refused after completed closing');
reset role;
select is((select state::text from public.shop_sessions where id=pg_temp.sess(6)),'closed','S6: the session stays closed');

-- ===== Revocation =====
update public.shop_memberships set revoked_at=now() where id='56511000-0000-4000-8000-000000000002';
set local role authenticated;
select pg_temp.act('56500000-0000-4000-8000-000000000002');
select throws_ok($$select public.worker_closing_status_v1(pg_temp.sess(1))$$,'42501','not_authorized','a revoked Worker cannot read the closing status');

-- ===== Privileges =====
reset role;
select ok(has_function_privilege('authenticated','public.worker_undo_closing_v1(uuid,integer)','execute')
  and not has_function_privilege('anon','public.worker_undo_closing_v1(uuid,integer)','execute')
  and not has_function_privilege('service_role','public.worker_undo_closing_v1(uuid,integer)','execute'),'undo is callable only by authenticated users');
select ok(has_function_privilege('authenticated','public.worker_closing_status_v1(uuid)','execute')
  and not has_function_privilege('anon','public.worker_closing_status_v1(uuid)','execute'),'status is callable only by authenticated users');
select ok(not has_function_privilege('authenticated','private.closing_undo_refusal(uuid,uuid,integer)','execute'),'the eligibility function is not callable by clients');
select throws_ok($$select public.resume_shop_trading((select id from public.shop_sessions limit 1),1)$$,'42501',null,'the existing Owner-only resume still refuses a caller who is not signed in');
select * from finish();
rollback;
