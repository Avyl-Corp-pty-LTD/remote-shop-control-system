begin;
select plan(13);

select lives_ok($$select private.assert_closing_regime_capabilities()$$,
  'closing regime capability check accepts the canonical cash basis helpers');
select is((select encode(extensions.digest(pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure),'sha256'),'hex')),
  '9efdd6b45aaa4ac079b735128711270166f82c00d07cb922da666c17abf265a9',
  'activated basis definition uses proven count-session order and the event-time float boundary');
select is((select encode(extensions.digest(pg_catalog.pg_get_functiondef('private.cash_session_basis_legacy(uuid,uuid)'::regprocedure),'sha256'),'hex')),
  '1d849a9495f9c9c5fe5bcbdbe020ca7abba2e8ddb8a16f0d3dd87b534b1df680',
  'legacy basis definition is frozen with the event-boundary correction');
select ok(pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure) like '%ms.session_ordinal>anchor_session.session_ordinal%'
  and pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure) like '%m.recorded_at>float_row.recorded_at%'
  and pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure) not like '%movement_watermark%'
  and pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure) like '%session_ordinal is null%',
  'activated basis requires proven session order for counts and uses the float event time, not the session-scoped watermark');
select ok(pg_catalog.pg_get_functiondef('private.cash_session_basis_legacy(uuid,uuid)'::regprocedure) like '%(ps.opened_at,ps.id)>(prior_count_open,prior_count_session)%'
  and pg_catalog.pg_get_functiondef('private.cash_session_basis_legacy(uuid,uuid)'::regprocedure) like '%m.recorded_at>float_recorded_at%'
  and pg_catalog.pg_get_functiondef('private.cash_session_basis_legacy(uuid,uuid)'::regprocedure) not like '%movement_watermark%',
  'legacy basis bounds count anchors by session order and float anchors by event time, not by the session-scoped watermark');
select ok(not exists(select 1 from pg_proc where proname in ('cash_correction','cash_refund')),
  'basis remediation adds no correction or refund RPC');

-- Zero-movement count boundary. Session B has a canonical count of 1100 and no
-- movements, so its count watermark is 0. Session A's +100 sale is already
-- absorbed by that count and must not be re-added. Session C's +50 sale is
-- carried. Expected basis for session D is 1150 on both helper paths.
set local session_replication_role = replica;
insert into public.shops(id,name) values
  ('fa000000-0000-4000-8000-000000000001','pre-13 legacy zero-movement count'),
  ('fa000000-0000-4000-8000-000000000002','pre-13 activated zero-movement count');
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,closed_at,closed_by,business_date) values
  ('fa100000-0000-4000-8000-00000000000a','fa000000-0000-4000-8000-000000000001','closed','2026-11-05T08:00:00Z','fa200000-0000-4000-8000-000000000001','2026-11-05T09:00:00Z','fa200000-0000-4000-8000-000000000001','2026-11-05'),
  ('fa100000-0000-4000-8000-00000000000b','fa000000-0000-4000-8000-000000000001','closed','2026-11-05T10:00:00Z','fa200000-0000-4000-8000-000000000001','2026-11-05T11:00:00Z','fa200000-0000-4000-8000-000000000001','2026-11-05'),
  ('fa100000-0000-4000-8000-00000000000c','fa000000-0000-4000-8000-000000000001','closed','2026-11-05T12:00:00Z','fa200000-0000-4000-8000-000000000001','2026-11-05T13:00:00Z','fa200000-0000-4000-8000-000000000001','2026-11-05'),
  ('fa100000-0000-4000-8000-00000000000d','fa000000-0000-4000-8000-000000000001','active','2026-11-05T14:00:00Z','fa200000-0000-4000-8000-000000000001',null,null,'2026-11-05'),
  ('fa110000-0000-4000-8000-00000000000a','fa000000-0000-4000-8000-000000000002','closed','2026-11-05T08:00:00Z','fa200000-0000-4000-8000-000000000001','2026-11-05T09:00:00Z','fa200000-0000-4000-8000-000000000001','2026-11-05'),
  ('fa110000-0000-4000-8000-00000000000b','fa000000-0000-4000-8000-000000000002','closed','2026-11-05T10:00:00Z','fa200000-0000-4000-8000-000000000001','2026-11-05T11:00:00Z','fa200000-0000-4000-8000-000000000001','2026-11-05'),
  ('fa110000-0000-4000-8000-00000000000c','fa000000-0000-4000-8000-000000000002','closed','2026-11-05T12:00:00Z','fa200000-0000-4000-8000-000000000001','2026-11-05T13:00:00Z','fa200000-0000-4000-8000-000000000001','2026-11-05'),
  ('fa110000-0000-4000-8000-00000000000d','fa000000-0000-4000-8000-000000000002','active','2026-11-05T14:00:00Z','fa200000-0000-4000-8000-000000000001',null,null,'2026-11-05');
update public.shop_sessions set session_ordinal=case id
    when 'fa110000-0000-4000-8000-00000000000a' then 1
    when 'fa110000-0000-4000-8000-00000000000b' then 2
    when 'fa110000-0000-4000-8000-00000000000c' then 3
    when 'fa110000-0000-4000-8000-00000000000d' then 4 end,
  session_order_basis='backfilled_proven'
where shop_id='fa000000-0000-4000-8000-000000000002';
update public.shop_session_counters set last_session_ordinal=4 where shop_id='fa000000-0000-4000-8000-000000000002';
insert into public.shop_session_state_history(id,session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at) values
  (gen_random_uuid(),'fa100000-0000-4000-8000-00000000000a','fa000000-0000-4000-8000-000000000001',3,'active','closing','fa200000-0000-4000-8000-000000000001','owner','2026-11-05T08:59:00Z'),
  (gen_random_uuid(),'fa100000-0000-4000-8000-00000000000a','fa000000-0000-4000-8000-000000000001',4,'closing','closed','fa200000-0000-4000-8000-000000000001','owner','2026-11-05T09:00:00Z'),
  (gen_random_uuid(),'fa100000-0000-4000-8000-00000000000b','fa000000-0000-4000-8000-000000000001',3,'active','closing','fa200000-0000-4000-8000-000000000001','owner','2026-11-05T10:59:00Z'),
  (gen_random_uuid(),'fa100000-0000-4000-8000-00000000000b','fa000000-0000-4000-8000-000000000001',4,'closing','closed','fa200000-0000-4000-8000-000000000001','owner','2026-11-05T11:00:00Z'),
  (gen_random_uuid(),'fa100000-0000-4000-8000-00000000000c','fa000000-0000-4000-8000-000000000001',3,'active','closing','fa200000-0000-4000-8000-000000000001','owner','2026-11-05T12:59:00Z'),
  (gen_random_uuid(),'fa100000-0000-4000-8000-00000000000c','fa000000-0000-4000-8000-000000000001',4,'closing','closed','fa200000-0000-4000-8000-000000000001','owner','2026-11-05T13:00:00Z'),
  (gen_random_uuid(),'fa110000-0000-4000-8000-00000000000a','fa000000-0000-4000-8000-000000000002',3,'active','closing','fa200000-0000-4000-8000-000000000001','owner','2026-11-05T08:59:00Z'),
  (gen_random_uuid(),'fa110000-0000-4000-8000-00000000000a','fa000000-0000-4000-8000-000000000002',4,'closing','closed','fa200000-0000-4000-8000-000000000001','owner','2026-11-05T09:00:00Z'),
  (gen_random_uuid(),'fa110000-0000-4000-8000-00000000000b','fa000000-0000-4000-8000-000000000002',3,'active','closing','fa200000-0000-4000-8000-000000000001','owner','2026-11-05T10:59:00Z'),
  (gen_random_uuid(),'fa110000-0000-4000-8000-00000000000b','fa000000-0000-4000-8000-000000000002',4,'closing','closed','fa200000-0000-4000-8000-000000000001','owner','2026-11-05T11:00:00Z'),
  (gen_random_uuid(),'fa110000-0000-4000-8000-00000000000c','fa000000-0000-4000-8000-000000000002',3,'active','closing','fa200000-0000-4000-8000-000000000001','owner','2026-11-05T12:59:00Z'),
  (gen_random_uuid(),'fa110000-0000-4000-8000-00000000000c','fa000000-0000-4000-8000-000000000002',4,'closing','closed','fa200000-0000-4000-8000-000000000001','owner','2026-11-05T13:00:00Z');
insert into public.cash_opening_floats(id,shop_id,shop_session_id,amount_cents,actor_user_id,recorded_at) values
  ('fa300000-0000-4000-8000-000000000001','fa000000-0000-4000-8000-000000000001','fa100000-0000-4000-8000-00000000000a',1000,'fa200000-0000-4000-8000-000000000001','2026-11-05T08:10:00Z'),
  ('fa300000-0000-4000-8000-000000000002','fa000000-0000-4000-8000-000000000002','fa110000-0000-4000-8000-00000000000a',1000,'fa200000-0000-4000-8000-000000000001','2026-11-05T08:10:00Z');
insert into public.cash_movements(id,shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id,recorded_at) values
  ('fa400000-0000-4000-8000-000000000001','fa000000-0000-4000-8000-000000000001',gen_random_uuid(),'fa100000-0000-4000-8000-00000000000a','fa200000-0000-4000-8000-000000000001','cash_sale',100,'in',gen_random_uuid(),'2026-11-05T08:20:00Z'),
  ('fa400000-0000-4000-8000-000000000002','fa000000-0000-4000-8000-000000000001',gen_random_uuid(),'fa100000-0000-4000-8000-00000000000c','fa200000-0000-4000-8000-000000000001','cash_sale',50,'in',gen_random_uuid(),'2026-11-05T12:20:00Z'),
  ('fa400000-0000-4000-8000-000000000003','fa000000-0000-4000-8000-000000000002',gen_random_uuid(),'fa110000-0000-4000-8000-00000000000a','fa200000-0000-4000-8000-000000000001','cash_sale',100,'in',gen_random_uuid(),'2026-11-05T08:20:00Z'),
  ('fa400000-0000-4000-8000-000000000004','fa000000-0000-4000-8000-000000000002',gen_random_uuid(),'fa110000-0000-4000-8000-00000000000c','fa200000-0000-4000-8000-000000000001','cash_sale',50,'in',gen_random_uuid(),'2026-11-05T12:20:00Z');
insert into public.cash_counts(id,shop_id,operation_id,shop_session_id,actor_user_id,closing_attempt_seq,basis_cents,basis_source,movement_watermark,movement_net_cents,expected_cents,counted_cents,variance_cents,supersedes_count_id,count_regime,recorded_at) values
  ('fa500000-0000-4000-8000-000000000001','fa000000-0000-4000-8000-000000000001',gen_random_uuid(),'fa100000-0000-4000-8000-00000000000b','fa200000-0000-4000-8000-000000000001',3,1100,'carried_uncounted',0,0,1100,1100,0,null,1,'2026-11-05T10:59:30Z'),
  ('fa500000-0000-4000-8000-000000000002','fa000000-0000-4000-8000-000000000002',gen_random_uuid(),'fa110000-0000-4000-8000-00000000000b','fa200000-0000-4000-8000-000000000001',3,1100,'carried_uncounted',0,0,1100,1100,0,null,1,'2026-11-05T10:59:30Z');
insert into public.closing_regime_activations(shop_id,activated_by,capability_version,boundary_session_id,boundary_closing_attempt_seq) values
  ('fa000000-0000-4000-8000-000000000002','fa200000-0000-4000-8000-000000000001','pre-13-zero-movement-v1','fa110000-0000-4000-8000-00000000000b',3);
set local session_replication_role = origin;

select is((select basis_cents::text||':'||basis_source from private.cash_session_basis_legacy('fa000000-0000-4000-8000-000000000001'::uuid,'fa100000-0000-4000-8000-00000000000d'::uuid)),
  '1150:carried_uncounted','legacy zero-movement count absorbs the earlier sale and carries only the later sale');
select is((select basis_cents::text||':'||basis_source from private.cash_session_basis('fa000000-0000-4000-8000-000000000002'::uuid,'fa110000-0000-4000-8000-00000000000d'::uuid)),
  '1150:carried_uncounted','activated zero-movement count absorbs the earlier sale and carries only the later sale');

create function pg_temp.basis_under_mutation(target_name text,needle text,replacement text,target_shop uuid,target_session uuid) returns bigint
language plpgsql security definer set search_path = '' as $function$
declare source text; mutant text; result bigint; signature regprocedure;
begin
  signature:=pg_catalog.to_regprocedure(target_name||'(uuid,uuid)');
  source:=pg_catalog.pg_get_functiondef(signature);
  mutant:=pg_catalog.replace(source,needle,replacement);
  if mutant=source then raise exception 'test_basis_mutation_needle_not_found:%',target_name; end if;
  execute mutant;
  begin
    execute pg_catalog.format('select basis_cents from %s($1,$2)',target_name) into result using target_shop,target_session;
  exception when others then
    execute source; raise;
  end;
  execute source;
  return result;
end;
$function$;

select is(pg_temp.basis_under_mutation('private.cash_session_basis_legacy',
  'and (ps.opened_at,ps.id)>(prior_count_open,prior_count_session) and (ps.opened_at,ps.id)<(current_open,current_id);',
  'and m.ledger_seq>prior_count.movement_watermark and (ps.opened_at,ps.id)<(current_open,current_id);',
  'fa000000-0000-4000-8000-000000000001'::uuid,'fa100000-0000-4000-8000-00000000000d'::uuid),
  1250::bigint,'legacy watermark-boundary mutation re-adds the absorbed +100 sale and returns 1250');
select is(pg_temp.basis_under_mutation('private.cash_session_basis',
  'ms.session_ordinal>anchor_session.session_ordinal',
  'm.ledger_seq>anchor_count.movement_watermark',
  'fa000000-0000-4000-8000-000000000002'::uuid,'fa110000-0000-4000-8000-00000000000d'::uuid),
  1250::bigint,'activated watermark-boundary mutation re-adds the absorbed +100 sale and returns 1250');
select is(encode(extensions.digest(pg_catalog.pg_get_functiondef('private.cash_session_basis_legacy(uuid,uuid)'::regprocedure),'sha256'),'hex'),
  '1d849a9495f9c9c5fe5bcbdbe020ca7abba2e8ddb8a16f0d3dd87b534b1df680','legacy helper definition is restored exactly after the boundary mutation');
select is(encode(extensions.digest(pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure),'sha256'),'hex'),
  '9efdd6b45aaa4ac079b735128711270166f82c00d07cb922da666c17abf265a9','activated helper definition is restored exactly after the boundary mutation');
select is((select basis_cents::text||':'||basis_source from private.cash_session_basis('fa000000-0000-4000-8000-000000000002'::uuid,'fa110000-0000-4000-8000-00000000000d'::uuid)),
  '1150:carried_uncounted','activated zero-movement count still returns 1150 after restoration');

select * from finish();
rollback;
