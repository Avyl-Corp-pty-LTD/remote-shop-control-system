begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('28000000-0000-4000-8000-000000000001','authenticated','authenticated','close-owner@test.invalid','',now(),'{}','{}'),
 ('28000000-0000-4000-8000-000000000002','authenticated','authenticated','close-worker@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values('28100000-0000-4000-8000-000000000002','Close integrity fixture');
insert into public.shops(id,name) values('28100000-0000-4000-8000-000000000003','Dormant close gate fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('28200000-0000-4000-8000-000000000002','28100000-0000-4000-8000-000000000002','28000000-0000-4000-8000-000000000001','owner'),
 ('28200000-0000-4000-8000-000000000003','28100000-0000-4000-8000-000000000002','28000000-0000-4000-8000-000000000002','worker'),
 ('28200000-0000-4000-8000-000000000004','28100000-0000-4000-8000-000000000003','28000000-0000-4000-8000-000000000001','owner');
insert into public.devices(shop_id,id,first_seen_by)
values('28100000-0000-4000-8000-000000000002','28300000-0000-4000-8000-000000000001','28000000-0000-4000-8000-000000000001');

create function pg_temp.act(actor uuid) returns void language sql as $$
 select set_config('request.jwt.claim.sub',actor::text,true);
 select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
revoke all on function pg_temp.act(uuid) from public;
grant execute on function pg_temp.act(uuid) to authenticated;
create function pg_temp.operation_env(op uuid,op_type text,payload_version integer,local_seq bigint,target_session uuid,payload jsonb) returns jsonb
language sql stable as $$
 select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',op_type,'payloadVersion',payload_version,
  'shopId','28100000-0000-4000-8000-000000000002','actorId','28000000-0000-4000-8000-000000000002',
  'deviceId','28300000-0000-4000-8000-000000000001','localSequence',local_seq,'shopSessionId',target_session,
  'clientCreatedAt','2026-10-13T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
revoke all on function pg_temp.operation_env(uuid,text,integer,bigint,uuid,jsonb) from public;
grant execute on function pg_temp.operation_env(uuid,text,integer,bigint,uuid,jsonb) to authenticated;

set local role authenticated;
select pg_temp.act('28000000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('28400000-0000-4000-8000-000000000002','28100000-0000-4000-8000-000000000002')$$,'Owner opens session');
select lives_ok($$select public.activate_shop_session('28400000-0000-4000-8000-000000000002')$$,'Owner activates session');
select lives_ok($$select public.begin_shop_closing_v2('28400000-0000-4000-8000-000000000002',3)$$,'Owner begins the 11.5 closing attempt');
-- The dormant shop enters legacy CLOSING BEFORE the deployment gate is enabled (once the gate is on, an unactivated
-- shop can no longer enter CLOSING, by migration 20261117130000); the assertions below still prove the dormant
-- shop cannot use the 11.5 close paths.
select lives_ok($$select public.open_shop_session('28400000-0000-4000-8000-000000000003','28100000-0000-4000-8000-000000000003')$$,'Owner opens a separate dormant shop session');
select lives_ok($$select public.activate_shop_session('28400000-0000-4000-8000-000000000003')$$,'Owner activates the dormant shop session');
select lives_ok($$select public.begin_shop_closing('28400000-0000-4000-8000-000000000003')$$,'dormant shop enters legacy CLOSING');
reset role;

set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select public.enable_closing_regime_activation('close-integrity-test-v1','28000000-0000-4000-8000-000000000001')$$,'trusted deployment enablement passes capability preflight');
select lives_ok($$select public.activate_stock_count_regime('28100000-0000-4000-8000-000000000002','28000000-0000-4000-8000-000000000001')$$,'trusted per-shop activation captures the active attempt boundary');
reset role;

-- The 11.5 v2 close and Owner prerequisite surfaces are unavailable in a
-- dormant shop, even after the deployment-wide gate has been enabled.
set local role authenticated;
select pg_temp.act('28000000-0000-4000-8000-000000000001');
select throws_ok($$select public.close_shop_session_v2('28400000-0000-4000-8000-000000000003',3,'28500000-0000-4000-8000-000000000010','{}'::jsonb)$$,
 'P0001','closing_regime_not_active','dormant shop cannot use the new normal close path');
select throws_ok($$select public.close_shop_session_with_exception('28400000-0000-4000-8000-000000000003',3,'28500000-0000-4000-8000-000000000011','device_or_system_failure',null,'{}'::text[])$$,
 'P0001','closing_regime_not_active','dormant shop cannot use the new exception close path');
select throws_ok($$select public.get_session_close_prerequisites('28100000-0000-4000-8000-000000000003','28400000-0000-4000-8000-000000000003')$$,
 'P0001','closing_regime_not_active','dormant shop cannot query 11.5-only prerequisite semantics');
reset role;
select is((select state from public.shop_sessions where id='28400000-0000-4000-8000-000000000003'),'closing','dormant refusal leaves legacy session state unchanged');
select is((select count(*)::integer from public.shop_session_closes where session_id='28400000-0000-4000-8000-000000000003'),0,'dormant refusal creates no close evidence');

set local role authenticated;
select pg_temp.act('28000000-0000-4000-8000-000000000001');
select throws_ok($$select public.close_shop_session_v2('28400000-0000-4000-8000-000000000002',3,'28500000-0000-4000-8000-000000000001','{}'::jsonb)$$,
 'P0001','close_blocked','normal close refuses when cash and stock evidence are both absent');
reset role;
select is((select state from public.shop_sessions where id='28400000-0000-4000-8000-000000000002'),'closing','blocked normal close has no session transition');
select is((select count(*)::integer from public.shop_session_closes where session_id='28400000-0000-4000-8000-000000000002'),0,'blocked normal close leaves no result');

-- Exception close is Owner-only even when the Worker knows the current attempt
-- and supplies the current missing set.
set local role authenticated;
select pg_temp.act('28000000-0000-4000-8000-000000000002');
select throws_ok($$select public.close_shop_session_with_exception('28400000-0000-4000-8000-000000000002',3,'28500000-0000-4000-8000-000000000013','device_or_system_failure',null,array['cash_count_missing'])$$,
 '42501','not_authorized','Worker cannot invoke Owner exception close');
reset role;
select is((select count(*)::integer from public.shop_session_closes where session_id='28400000-0000-4000-8000-000000000002'),0,'Worker exception refusal creates no close row');
select is((select count(*)::integer from public.shop_session_close_exceptions where close_id='28500000-0000-4000-8000-000000000013'),0,'Worker exception refusal creates no exception row');
select is((select count(*)::integer from public.shop_session_close_exception_items where close_id='28500000-0000-4000-8000-000000000013'),0,'Worker exception refusal creates no exception items');
select is((select state from public.shop_sessions where id='28400000-0000-4000-8000-000000000002'),'closing','Worker exception refusal leaves the session unchanged');

set local role authenticated;
select pg_temp.act('28000000-0000-4000-8000-000000000001');
select throws_ok($$select public.close_shop_session_with_exception('28400000-0000-4000-8000-000000000002',3,'28500000-0000-4000-8000-000000000002','device_or_system_failure',null,'{}'::text[])$$,
 'P0001','missing_items_changed','stale incomplete acknowledgement refuses');
select lives_ok($$select public.close_shop_session_with_exception('28400000-0000-4000-8000-000000000002',3,'28500000-0000-4000-8000-000000000002','device_or_system_failure',null,array['cash_count_missing'])$$,'Owner exception close accepts the exact computed missing set');
select lives_ok($$select public.close_shop_session_with_exception('28400000-0000-4000-8000-000000000002',3,'28500000-0000-4000-8000-000000000002','device_or_system_failure',null,array['cash_count_missing'])$$,'same close ID and full payload replays the canonical close result');
select throws_ok($$select public.close_shop_session_with_exception('28400000-0000-4000-8000-000000000002',3,'28500000-0000-4000-8000-000000000002','operational_emergency',null,array['cash_count_missing'])$$,
 'P0001','close_id_conflict','same close ID with changed payload conflicts');
reset role;
select is((select mode from public.shop_session_closes where session_id='28400000-0000-4000-8000-000000000002'),'exception','immutable result records exception mode');
select is((select cash_status||':'||stock_status||':'||coalesce(cash_count_id::text,'NULL')||':'||coalesce(stock_count_id::text,'NULL') from public.shop_session_closes where session_id='28400000-0000-4000-8000-000000000002'),'missing_excepted:grandfathered_exempt:NULL:NULL','exception result does not fabricate missing evidence and preserves exact grandfathering');
select is((select array_agg(item_code order by item_code)::text from public.shop_session_close_exception_items where close_id='28500000-0000-4000-8000-000000000002'),'{cash_count_missing}','persisted exception items equal the computed missing set');
select is((select count(*)::integer from public.cash_counts where shop_session_id='28400000-0000-4000-8000-000000000002'),0,'exception does not fabricate a cash count');
select is((select state from public.shop_sessions where id='28400000-0000-4000-8000-000000000002'),'closed','valid exception close makes session terminal');
select lives_ok('set constraints all immediate','deferred close integrity accepts the valid exception structure at transaction boundary');

select throws_ok($$update public.shop_session_closes set mode='normal' where close_id='28500000-0000-4000-8000-000000000002'$$,
 '42501','close evidence is immutable and RPC controlled','trusted direct UPDATE cannot rewrite close history');
select throws_ok($$delete from public.shop_session_close_exception_items where close_id='28500000-0000-4000-8000-000000000002'$$,
 '42501','close evidence is immutable and RPC controlled','trusted direct DELETE cannot drift the missing set');
create function pg_temp.deferred_shape_rejected(statement text,expected_error text) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare message text;
begin
  begin
    alter table public.shop_session_closes disable trigger shop_session_closes_guard;
    alter table public.shop_session_close_exceptions disable trigger shop_session_close_exceptions_guard;
    alter table public.shop_session_close_exception_items disable trigger shop_session_close_exception_items_guard;
    execute statement;
    alter table public.shop_session_closes enable trigger shop_session_closes_guard;
    alter table public.shop_session_close_exceptions enable trigger shop_session_close_exceptions_guard;
    alter table public.shop_session_close_exception_items enable trigger shop_session_close_exception_items_guard;
    set constraints all immediate;
    return false;
  exception when others then
    get stacked diagnostics message=message_text;
    if position(expected_error in message)=0 then raise; end if;
    return true;
  end;
end;
$function$;
revoke all on function pg_temp.deferred_shape_rejected(text,text) from public;
select ok(pg_temp.deferred_shape_rejected($$update public.shop_session_closes set mode='normal' where close_id='28500000-0000-4000-8000-000000000002'$$,'shop_session_closes_ck14'),'normal close with missing status is rejected by the same-row contract');
select ok(pg_temp.deferred_shape_rejected($$insert into public.shop_session_close_exception_items(shop_id,close_id,item_code) values('28100000-0000-4000-8000-000000000002','28500000-0000-4000-8000-000000000002','stock_count_missing')$$,'close_exception_items_mismatch'),'deferred integrity rejects an extra missing-prerequisite item');
select ok(pg_temp.deferred_shape_rejected($$delete from public.shop_session_close_exception_items where shop_id='28100000-0000-4000-8000-000000000002' and close_id='28500000-0000-4000-8000-000000000002' and item_code='cash_count_missing'$$,'close_exception_items_mismatch'),'deferred integrity rejects omission of the actual missing item');
select ok(pg_temp.deferred_shape_rejected($$delete from public.shop_session_close_exception_items where close_id='28500000-0000-4000-8000-000000000002'; delete from public.shop_session_close_exceptions where close_id='28500000-0000-4000-8000-000000000002'$$,'close_exception_items_mismatch'),'deferred integrity rejects exception close with no exception row or items');
select ok(pg_temp.deferred_shape_rejected($$update public.shop_session_closes set stock_status='missing_excepted' where close_id='28500000-0000-4000-8000-000000000002'$$,'close_evidence_status_mismatch'),'deferred integrity rejects missing stock status without its exact missing item');
select ok(pg_temp.deferred_shape_rejected($$delete from public.shop_session_close_exception_items where close_id='28500000-0000-4000-8000-000000000002'$$,'close_exception_items_mismatch'),'deferred integrity rejects an exception with an empty missing set');
select ok(pg_temp.deferred_shape_rejected($$delete from public.shop_session_close_exceptions where close_id='28500000-0000-4000-8000-000000000002'$$,'shop_session_close_exception_items_shop_id_close_id_fkey'),'exception row cannot be removed while immutable missing-item children refer to it');
select ok(pg_temp.deferred_shape_rejected($$update public.shop_session_closes set mode='normal',cash_status='satisfied' where close_id='28500000-0000-4000-8000-000000000002'$$,'shop_session_closes_ck16_cash'),'satisfied cash without evidence is rejected by same-row evidence equivalence');
select ok(pg_temp.deferred_shape_rejected($$update public.shop_session_closes set stock_status='satisfied' where close_id='28500000-0000-4000-8000-000000000002'$$,'shop_session_closes_ck16_stock'),'satisfied stock without evidence is rejected by same-row evidence equivalence');
select ok(pg_temp.deferred_shape_rejected($$update public.shop_session_closes set cash_count_id=gen_random_uuid() where close_id='28500000-0000-4000-8000-000000000002'$$,'shop_session_closes_ck16_cash'),'missing cash with a fabricated evidence id is rejected');
select ok(pg_temp.deferred_shape_rejected($$update public.shop_session_closes set stock_count_id=gen_random_uuid() where close_id='28500000-0000-4000-8000-000000000002'$$,'shop_session_closes_ck16_stock'),'missing stock with a fabricated evidence id is rejected');
select ok(pg_temp.deferred_shape_rejected($$update public.shop_session_closes set mode='normal',cash_status='satisfied',cash_count_id=gen_random_uuid() where close_id='28500000-0000-4000-8000-000000000002'$$,'shop_session_closes_shop_id_cash_count_id_session_id_closi'),'exact-attempt evidence FK rejects a fabricated satisfied count reference');
select ok(pg_temp.deferred_shape_rejected($$update public.shop_session_closes set shop_id=gen_random_uuid() where close_id='28500000-0000-4000-8000-000000000002'$$,'shop_session_close_exceptions_shop_id_close_id_fkey'),'close shop identity FK rejects a cross-shop close');
-- A fabricated session id violates three session-identity foreign keys at once (sessions, closed
-- history and closing attempt). Postgres reports whichever referential trigger fires first, which
-- depends on object ids, so accept the shop_session_closes_session_id_shop_id_* family.
select ok(pg_temp.deferred_shape_rejected($$update public.shop_session_closes set session_id=gen_random_uuid() where close_id='28500000-0000-4000-8000-000000000002'$$,'violates foreign key constraint "shop_session_closes_session_id_shop_id_'),'close session identity FK rejects a cross-session close');
select ok(pg_temp.deferred_shape_rejected($$update public.shop_session_closes set closing_attempt_seq=99 where close_id='28500000-0000-4000-8000-000000000002'$$,'shop_session_closes_ck17'),'close attempt CHECK rejects a nonexistent or wrong attempt before the FK check');
select throws_ok($$insert into public.shop_session_close_exception_items(shop_id,close_id,item_code) values('28100000-0000-4000-8000-000000000002','28500000-0000-4000-8000-000000000002','cash_count_missing')$$,
 '42501','close evidence is immutable and RPC controlled','direct duplicate-item write is blocked before it can rewrite the accepted missing set');
select ok(pg_temp.deferred_shape_rejected($$insert into public.shop_session_close_exception_items(shop_id,close_id,item_code) values('28100000-0000-4000-8000-000000000002','28500000-0000-4000-8000-000000000002','cash_count_missing')$$,'shop_session_close_exception_items_pkey'),'duplicate item is rejected by the relational primary key when the trusted guard is bypassed');
select throws_ok($$update public.shop_session_closes set cash_status='satisfied',cash_count_id=gen_random_uuid() where close_id='28500000-0000-4000-8000-000000000002'$$,
 '42501','close evidence is immutable and RPC controlled','direct forged evidence write is blocked before it can rewrite close history');
set local role authenticated;
select pg_temp.act('28000000-0000-4000-8000-000000000001');
select throws_ok($$select public.close_shop_session_with_exception('28400000-0000-4000-8000-000000000002',3,'28500000-0000-4000-8000-000000000003','operational_emergency',null,array['cash_count_missing','stock_count_missing'])$$,
 'P0001','session_already_closed','second close ID cannot create another close result');
reset role;
select is((select count(*)::integer from public.shop_session_state_history where session_id='28400000-0000-4000-8000-000000000002' and to_state='closed'),1,'exactly one CLOSED history transition exists');

-- Real evidence drives the canonical no-missing branch: an empty stock scope
-- is complete, and an explicit zero cash count is still valid evidence.
set constraints all deferred;
set local role authenticated;
select pg_temp.act('28000000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('28400000-0000-4000-8000-000000000004','28100000-0000-4000-8000-000000000002')$$,'Owner opens a second activated session for the no-exception control');
select lives_ok($$select public.activate_shop_session('28400000-0000-4000-8000-000000000004')$$,'Owner activates the no-exception control session');
select lives_ok($$select public.begin_shop_closing_v2('28400000-0000-4000-8000-000000000004',3)$$,'Owner begins the no-exception control attempt');
reset role;
set local role authenticated;
select pg_temp.act('28000000-0000-4000-8000-000000000002');
create temporary table real_stock_context(result jsonb);
insert into real_stock_context select public.list_count_scope('28100000-0000-4000-8000-000000000002','28400000-0000-4000-8000-000000000004');
select is((public.stock_count_submit(pg_temp.operation_env('28600000-0000-4000-8000-000000000001','stock.count_submit',1,1,'28400000-0000-4000-8000-000000000004',
 jsonb_build_object('countId','28700000-0000-4000-8000-000000000001','closingAttemptSeq',((select result->'blindContext' from real_stock_context)->>'closingAttemptSeq')::integer,
 'blindContext',(select result->'blindContext' from real_stock_context),'localUnsyncedPhysicalCount',0,'lines','[]'::jsonb)))->>'code'),'stock_count_recorded','real complete empty stock scope satisfies stock evidence');
create temporary table real_cash_context(result jsonb);
insert into real_cash_context select public.get_cash_count_context('28100000-0000-4000-8000-000000000002','28400000-0000-4000-8000-000000000004');
select is((public.cash_count(pg_temp.operation_env('28600000-0000-4000-8000-000000000002','cash.count',2,2,'28400000-0000-4000-8000-000000000004',
 jsonb_build_object('countId','28700000-0000-4000-8000-000000000002','countedCents','0','blindContext',(select result from real_cash_context),
 'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))))->>'code'),'cash_counted','real explicit zero cash count satisfies cash evidence');
reset role;
set local role authenticated;
select pg_temp.act('28000000-0000-4000-8000-000000000001');
select is((public.get_session_close_prerequisites('28100000-0000-4000-8000-000000000002','28400000-0000-4000-8000-000000000004')->'missingItems'),'[]'::jsonb,'canonical close prerequisite derivation reports no missing evidence');
select throws_ok($$select public.close_shop_session_with_exception('28400000-0000-4000-8000-000000000004',3,'28500000-0000-4000-8000-000000000012','operational_emergency',null,'{}'::text[])$$,
 'P0001','no_exception_needed','Owner exception path refuses when canonical prerequisites are already satisfied');
reset role;
select is((select count(*)::integer from public.shop_session_closes where session_id='28400000-0000-4000-8000-000000000004'),0,'no_exception_needed refusal creates no close result');
select is((select count(*)::integer from public.shop_session_close_exceptions e join public.shop_session_closes c using(shop_id,close_id) where c.session_id='28400000-0000-4000-8000-000000000004'),0,'no_exception_needed refusal creates no exception row');
select is((select count(*)::integer from public.shop_session_close_exception_items i join public.shop_session_closes c using(shop_id,close_id) where c.session_id='28400000-0000-4000-8000-000000000004'),0,'no_exception_needed refusal creates no exception items');
select is((select state from public.shop_sessions where id='28400000-0000-4000-8000-000000000004'),'closing','no_exception_needed refusal does not close the session');
set local role authenticated;
select pg_temp.act('28000000-0000-4000-8000-000000000001');
select lives_ok($$select public.close_shop_session_v2('28400000-0000-4000-8000-000000000004',3,'28500000-0000-4000-8000-000000000017','{"countId":"28700000-0000-4000-8000-000000000002"}'::jsonb)$$,'normal close consumes the complete evidence before the next session opens');
reset role;
select is((select state from public.shop_sessions where id='28400000-0000-4000-8000-000000000004'),'closed','complete-evidence session is closed before the acknowledgement case');

-- With both prerequisites absent, the canonical missing set is sorted and
-- acknowledged as an ordered array. Reordering or duplicating its members is
-- refused; the exact canonical array is accepted.
set local role authenticated;
select pg_temp.act('28000000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('28400000-0000-4000-8000-000000000005','28100000-0000-4000-8000-000000000002')$$,'Owner opens an attempt for ordered acknowledgement proof');
select lives_ok($$select public.activate_shop_session('28400000-0000-4000-8000-000000000005')$$,'Owner activates ordered acknowledgement proof session');
select lives_ok($$select public.begin_shop_closing_v2('28400000-0000-4000-8000-000000000005',3)$$,'Owner begins ordered acknowledgement proof attempt');
select is((public.get_session_close_prerequisites('28100000-0000-4000-8000-000000000002','28400000-0000-4000-8000-000000000005')->'missingItems'),'["cash_count_missing","stock_count_missing"]'::jsonb,'canonical missing set is emitted in sorted order');
select throws_ok($$select public.close_shop_session_with_exception('28400000-0000-4000-8000-000000000005',3,'28500000-0000-4000-8000-000000000014','operational_emergency',null,array['stock_count_missing','cash_count_missing'])$$,
 'P0001','missing_items_changed','reordered canonical acknowledgement is refused');
select throws_ok($$select public.close_shop_session_with_exception('28400000-0000-4000-8000-000000000005',3,'28500000-0000-4000-8000-000000000015','operational_emergency',null,array['cash_count_missing','cash_count_missing','stock_count_missing'])$$,
 'P0001','missing_items_changed','duplicate acknowledgement item is refused');
reset role;
select is((select count(*)::integer from public.shop_session_closes where session_id='28400000-0000-4000-8000-000000000005'),0,'reordered and duplicate acknowledgements create no close result');
select is((select count(*)::integer from public.shop_session_close_exceptions where close_id in ('28500000-0000-4000-8000-000000000014','28500000-0000-4000-8000-000000000015')),0,'reordered and duplicate acknowledgements create no exception rows');
set local role authenticated;
select pg_temp.act('28000000-0000-4000-8000-000000000001');
select lives_ok($$select public.close_shop_session_with_exception('28400000-0000-4000-8000-000000000005',3,'28500000-0000-4000-8000-000000000016','operational_emergency',null,array['cash_count_missing','stock_count_missing'])$$,'exact canonical ordered missing set is accepted');
reset role;
select is((select array_agg(item_code order by item_code)::text from public.shop_session_close_exception_items where close_id='28500000-0000-4000-8000-000000000016'),'{cash_count_missing,stock_count_missing}','accepted exception persists exactly the canonical missing set');

select * from finish();
rollback;
