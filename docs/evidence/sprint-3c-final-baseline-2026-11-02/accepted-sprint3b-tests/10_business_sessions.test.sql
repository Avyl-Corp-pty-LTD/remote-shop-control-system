begin;
select plan(69);

select has_type('public','shop_session_state','session state enum exists');
select is((select string_agg(enumlabel,',' order by enumsortorder) from pg_enum where enumtypid='public.shop_session_state'::regtype),'open,active,closing,closed','state values and order are canonical');
select has_table('public','shop_sessions','sessions table exists');
select has_table('public','shop_session_state_history','history table exists');
select ok((select relrowsecurity from pg_class where oid='public.shop_sessions'::regclass),'session RLS enabled');
select ok((select relrowsecurity from pg_class where oid='public.shop_session_state_history'::regclass),'history RLS enabled');
select ok(exists(select 1 from pg_index where indrelid='public.shop_sessions'::regclass and indisunique and indpred is not null),'one-current-session partial unique index exists');
select ok(exists(select 1 from pg_constraint where conrelid='public.shop_sessions'::regclass and conname='shop_sessions_id_shop_unique'),'session/shop composite key exists');
select ok(exists(select 1 from pg_constraint where conrelid='public.shop_session_state_history'::regclass and conname='shop_session_history_session_shop_fkey'),'history has composite session/shop FK');
select ok(not has_table_privilege('authenticated','public.shop_sessions','insert'),'authenticated cannot insert sessions directly');
select ok(not has_table_privilege('authenticated','public.shop_sessions','update'),'authenticated cannot update sessions directly');
select ok(not has_table_privilege('authenticated','public.shop_session_state_history','insert'),'authenticated cannot insert history directly');
select ok(not has_function_privilege('anon','public.open_shop_session(uuid,uuid)','execute'),'anon cannot open sessions');
select ok(has_function_privilege('authenticated','public.close_shop_session(uuid)','execute'),'authenticated can call lifecycle wrapper');
select ok(not has_function_privilege('authenticated','private.transition_shop_session(uuid,uuid,public.shop_session_state,public.shop_session_state,uuid,public.shop_role)','execute'),'private lifecycle core is hidden');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid='public.open_shop_session(uuid,uuid)'::regprocedure),'public wrapper pins empty search_path');
select ok((select prosecdef from pg_proc where oid='public.close_shop_session(uuid)'::regprocedure),'public wrapper is security definer');

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('10000000-0000-4000-8000-000000000011','authenticated','authenticated','session-owner@example.test','',now(),'{}','{}'),
 ('10000000-0000-4000-8000-000000000012','authenticated','authenticated','session-worker@example.test','',now(),'{}','{}'),
 ('10000000-0000-4000-8000-000000000013','authenticated','authenticated','session-outsider@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('20000000-0000-4000-8000-000000000011','Session Shop'),('20000000-0000-4000-8000-000000000012','Other Session Shop'),('20000000-0000-4000-8000-000000000013','Date Boundary Shop');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('20000000-0000-4000-8000-000000000011','10000000-0000-4000-8000-000000000011','owner'),
 ('20000000-0000-4000-8000-000000000011','10000000-0000-4000-8000-000000000012','worker'),
 ('20000000-0000-4000-8000-000000000012','10000000-0000-4000-8000-000000000011','owner');

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000012',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000012","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('40000000-0000-4000-8000-000000000011','20000000-0000-4000-8000-000000000011')$$,'worker opens session');
select is((select state::text from public.shop_sessions where id='40000000-0000-4000-8000-000000000011'),'open','new session remains open until activation');
select is((select business_date::text from public.shop_sessions where id='40000000-0000-4000-8000-000000000011'),(select (opened_at at time zone 'Africa/Johannesburg')::date::text from public.shop_sessions where id='40000000-0000-4000-8000-000000000011'),'server opening timestamp determines business date');
select is((select seq from public.shop_session_state_history where session_id='40000000-0000-4000-8000-000000000011'),1,'opening event is sequence one');
select is((select changed_by from public.shop_session_state_history where session_id='40000000-0000-4000-8000-000000000011'),'10000000-0000-4000-8000-000000000012'::uuid,'history actor is auth.uid');
select is((select actor_role::text from public.shop_session_state_history where session_id='40000000-0000-4000-8000-000000000011'),'worker','history records current membership role');
select is((select count(*)::int from public.shop_session_state_history where session_id='40000000-0000-4000-8000-000000000011'),1,'opening and history commit together');
select throws_ok($$select public.close_shop_session('40000000-0000-4000-8000-000000000011')$$,'P0001','illegal_transition','open cannot close directly');
select lives_ok($$select public.activate_shop_session('40000000-0000-4000-8000-000000000011')$$,'open activates');
select lives_ok($$select public.begin_shop_closing('40000000-0000-4000-8000-000000000011')$$,'active enters closing');
select throws_ok($$select public.resume_shop_trading('40000000-0000-4000-8000-000000000011',(select max(seq) from public.shop_session_state_history where session_id='40000000-0000-4000-8000-000000000011' and to_state='closing'))$$,'42501','not_authorized','same-shop Worker cannot resume a legacy shop');
select is((select state::text from public.shop_sessions where id='40000000-0000-4000-8000-000000000011'),'closing','denied Worker resume leaves session state unchanged');
select is((select count(*)::int from public.shop_session_state_history where session_id='40000000-0000-4000-8000-000000000011'),3,'denied Worker resume writes no history');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000011',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000011","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.resume_shop_trading('40000000-0000-4000-8000-000000000011',(select max(seq) from public.shop_session_state_history where session_id='40000000-0000-4000-8000-000000000011' and to_state='closing'))$$,'Owner resumes a legacy shop');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000012',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000012","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.begin_shop_closing('40000000-0000-4000-8000-000000000011')$$,'active can begin closing again');
select lives_ok($$select public.close_shop_session('40000000-0000-4000-8000-000000000011')$$,'closing can close');
select is((select state::text from public.shop_sessions where id='40000000-0000-4000-8000-000000000011'),'closed','closed is terminal current state');
select is((select count(*)::int from public.shop_session_state_history where session_id='40000000-0000-4000-8000-000000000011'),6,'all lifecycle events recorded');
select throws_ok($$select public.activate_shop_session('40000000-0000-4000-8000-000000000011')$$,'P0001','illegal_transition','closed cannot reopen');
select lives_ok($$select public.open_shop_session('40000000-0000-4000-8000-000000000011','20000000-0000-4000-8000-000000000011')$$,'same id and actor retry returns existing session');
select lives_ok($$select public.open_shop_session('40000000-0000-4000-8000-000000000012','20000000-0000-4000-8000-000000000011')$$,'new session opens after prior session closes');
select is((select count(*)::int from public.shop_sessions where shop_id='20000000-0000-4000-8000-000000000011' and state<>'closed'),1,'closed history does not block a new session');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000011',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000011","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.open_shop_session('40000000-0000-4000-8000-000000000014','20000000-0000-4000-8000-000000000012')$$,'active Owner opens an independent shop session');
select lives_ok($$select public.activate_shop_session('40000000-0000-4000-8000-000000000014')$$,'active Owner invokes a legal lifecycle transition');
select is((select actor_role::text from public.shop_session_state_history where session_id='40000000-0000-4000-8000-000000000014' and seq=2),'owner','Owner transition role is attributed');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000012',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000012","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.begin_shop_closing('40000000-0000-4000-8000-000000000012')$$,'P0001','illegal_transition','open cannot skip to closing');
select throws_ok($$select public.begin_shop_closing('40000000-0000-4000-8000-000000000011')$$,'P0001','illegal_transition','closed cannot transition to closing');
select throws_ok($$select public.activate_shop_session('40000000-0000-4000-8000-000000000014')$$,'P0002','session_not_found','cross-shop lifecycle call hides foreign session existence');
select throws_ok($$select public.activate_shop_session('40000000-0000-4000-8000-000000000099')$$,'P0002','session_not_found','unknown lifecycle call has same anti-oracle outcome');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000013',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000013","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.activate_shop_session('40000000-0000-4000-8000-000000000012')$$,'P0002','session_not_found','authenticated outsider cannot transition another shop session');
reset role;

select throws_ok($$update public.shop_sessions set state='active' where id='40000000-0000-4000-8000-000000000012'$$,'23514',null,'direct state change cannot bypass history');
select throws_ok($$delete from public.shop_sessions where id='40000000-0000-4000-8000-000000000011'$$,'23514',null,'session delete is guarded');
select throws_ok($$update public.shop_session_state_history set to_state='closed' where session_id='40000000-0000-4000-8000-000000000011'$$,'42501',null,'history update is guarded');
select throws_ok($$delete from public.shop_session_state_history where session_id='40000000-0000-4000-8000-000000000011'$$,'42501',null,'history delete is guarded');
select is((select count(*)::int from public.shop_session_state_history h join public.shop_sessions s on s.id=h.session_id where h.session_id='40000000-0000-4000-8000-000000000011' and h.seq=(select max(seq) from public.shop_session_state_history where session_id=s.id) and h.to_state=s.state),1,'latest history state matches current state');

select is(('2026-10-05 21:59:59Z'::timestamptz at time zone 'Africa/Johannesburg')::date::text,'2026-10-05','business date before Johannesburg midnight remains prior date');
select is(('2026-10-05 22:00:00Z'::timestamptz at time zone 'Africa/Johannesburg')::date::text,'2026-10-06','business date at Johannesburg midnight advances');
select is(('2026-10-05 16:00:00Z'::timestamptz at time zone 'Africa/Johannesburg')::date::text,'2026-10-05','Johannesburg opening date is based on opened_at');
select lives_ok($$do $test$ begin
  perform set_config('avyl.session_lifecycle','trusted',true);
  insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date)
    values ('40000000-0000-4000-8000-000000000013','20000000-0000-4000-8000-000000000013','open','2026-10-05 16:00:00Z','10000000-0000-4000-8000-000000000012','2026-10-05');
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
    values ('40000000-0000-4000-8000-000000000013','20000000-0000-4000-8000-000000000013',1,null,'open','10000000-0000-4000-8000-000000000012','worker','2026-10-05 16:00:00Z');
  update public.shop_sessions set state='active' where id='40000000-0000-4000-8000-000000000013';
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at) values ('40000000-0000-4000-8000-000000000013','20000000-0000-4000-8000-000000000013',2,'open','active','10000000-0000-4000-8000-000000000012','worker','2026-10-05 16:00:01Z');
  update public.shop_sessions set state='closing' where id='40000000-0000-4000-8000-000000000013';
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at) values ('40000000-0000-4000-8000-000000000013','20000000-0000-4000-8000-000000000013',3,'active','closing','10000000-0000-4000-8000-000000000012','worker','2026-10-05 16:00:02Z');
  update public.shop_sessions set state='closed',closed_at='2026-10-05 23:30:00Z',closed_by='10000000-0000-4000-8000-000000000012' where id='40000000-0000-4000-8000-000000000013';
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at) values ('40000000-0000-4000-8000-000000000013','20000000-0000-4000-8000-000000000013',4,'closing','closed','10000000-0000-4000-8000-000000000012','worker','2026-10-05 23:30:00Z');
end $test$ $$,'session may close after midnight while retaining opening business date');
select is((select business_date::text from public.shop_sessions where id='40000000-0000-4000-8000-000000000013'),'2026-10-05','persisted cross-midnight session keeps opened business date');


select set_config('avyl.session_lifecycle','trusted',true);
select throws_ok($$insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role) values ('40000000-0000-4000-8000-000000000012','20000000-0000-4000-8000-000000000011',2,'closed','open','10000000-0000-4000-8000-000000000012','worker')$$,'23514',null,'closed to open is not a legal history pair');
select throws_ok($$insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role) values ('40000000-0000-4000-8000-000000000012','20000000-0000-4000-8000-000000000011',2,'open','closed','10000000-0000-4000-8000-000000000012','worker')$$,'23514',null,'open to closed is not a legal history pair');
select set_config('avyl.session_lifecycle','untrusted',true);
select lives_ok($$do $test$
declare caught text;
begin
  begin
    set constraints shop_session_state_consistency_from_session deferred;
    perform set_config('avyl.session_lifecycle','trusted',true);
    update public.shop_sessions set state='active' where id='40000000-0000-4000-8000-000000000012';
    perform set_config('avyl.session_lifecycle','untrusted',true);
    set constraints shop_session_state_consistency_from_session immediate;
  exception when check_violation then caught := sqlerrm;
  end;
  if caught is distinct from 'session state and history diverged' then
    raise exception 'deferred session consistency did not reject divergence: %', caught;
  end if;
end $test$ $$,'deferred current-state trigger rejects mutation without matching history');
select is((select state::text from public.shop_sessions where id='40000000-0000-4000-8000-000000000012'),'open','failed deferred state mutation rolls back');
select lives_ok($$do $test$
declare caught text;
begin
  begin
    set constraints shop_session_state_consistency_from_history deferred;
    perform set_config('avyl.session_lifecycle','trusted',true);
    insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role)
      values ('40000000-0000-4000-8000-000000000012','20000000-0000-4000-8000-000000000011',2,'open','active','10000000-0000-4000-8000-000000000012','worker');
    perform set_config('avyl.session_lifecycle','untrusted',true);
    set constraints shop_session_state_consistency_from_history immediate;
  exception when check_violation then caught := sqlerrm;
  end;
  if caught is distinct from 'session state and history diverged' then
    raise exception 'deferred history consistency did not reject divergence: %', caught;
  end if;
end $test$ $$,'deferred history trigger rejects latest state without matching current state');
select is((select count(*)::int from public.shop_session_state_history where session_id='40000000-0000-4000-8000-000000000012'),1,'failed deferred history append rolls back');

create or replace function private.shop_session_close_blockers(target_session_id uuid)
returns table(blocker_code text) language sql stable security definer set search_path = ''
as $function$ select 'test_blocker'::text $function$;
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000012',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000012","role":"authenticated","aud":"authenticated"}',true);
select lives_ok($$select public.activate_shop_session('40000000-0000-4000-8000-000000000012')$$,'new session activates before blocker check');
select throws_ok($$select public.close_shop_session('40000000-0000-4000-8000-000000000012')$$,'P0001','illegal_transition','active cannot skip directly to closed');
select lives_ok($$select public.begin_shop_closing('40000000-0000-4000-8000-000000000012')$$,'new session enters closing before blocker check');
select throws_ok($$select public.close_shop_session('40000000-0000-4000-8000-000000000012')$$,'P0001','close_blocked','close command consults blocker hook and refuses closure');
reset role;
update public.shop_memberships set revoked_at=now() where shop_id='20000000-0000-4000-8000-000000000011' and user_id='10000000-0000-4000-8000-000000000012' and revoked_at is null;
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000012',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000012","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.resume_shop_trading('40000000-0000-4000-8000-000000000012',1)$$,'42501','not_authorized','revoked Worker cannot take otherwise legal resume transition');
reset role;
update public.shop_memberships set revoked_at=now() where shop_id='20000000-0000-4000-8000-000000000012' and user_id='10000000-0000-4000-8000-000000000011' and revoked_at is null;
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000011',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000011","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.begin_shop_closing('40000000-0000-4000-8000-000000000014')$$,'42501','not_authorized','revoked Owner cannot take otherwise legal closing transition');
reset role;

select * from finish();
rollback;
