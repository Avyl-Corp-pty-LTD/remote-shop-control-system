begin;
-- Default-run gate. `supabase test db` runs every file in this directory against the generic
-- `postgres` database, where this destructive suite must never run and where its isolation guard
-- below correctly raises. Skip cleanly unless the database is one of the named replay clusters.
-- This only decides whether to start: the isolation guard below stays the authority on whether
-- the suite may mutate anything, and its checks are unchanged. Keep this list equal to the guard's.
select (current_database() like 'luna_s3a_c1c7_clean_%'
  or current_database() in ('luna_s3d_expense_seed_20261030','luna_s3d_review_s1c_20261102',
    'luna_s3d_review_cert175c_20261102')) as named_replay \gset
\if :named_replay
\else
  \echo 1..0 # SKIP suite 490 mutates a cluster-wide role grant and runs only on a named C1-C7 clean replay database
  \quit
\endif

select no_plan();

-- This suite deliberately mutates a cluster-wide PostgreSQL role grant in N-8.
-- Run only on the named, disposable C1-C7 clean replay cluster, never on the
-- shared Sprint 2 cluster or a hosted database.
do $isolation_guard$
begin
  if not (current_database() like 'luna_s3a_c1c7_clean_%'
       or (current_database()='luna_s3d_expense_seed_20261030'
         and (select system_identifier=7703584262823354421 from pg_catalog.pg_control_system()))
       or (current_database()='luna_s3d_review_s1c_20261102'
         and (select system_identifier=7703612928994820137 from pg_catalog.pg_control_system()))
       or (current_database()='luna_s3d_review_cert175c_20261102'
         and (select system_identifier=7703612928994820137 from pg_catalog.pg_control_system()))
       )
     or (select system_identifier=7702716698122952755 from pg_catalog.pg_control_system())
     or current_user<>'postgres'
     or current_setting('server_version_num')::integer/10000<>17 then
    raise exception 'suite_490_requires_isolated_postgresql_17_clean_replay' using errcode='P0001';
  end if;
end
$isolation_guard$;
select ok((current_database() like 'luna_s3a_c1c7_clean_%'
    or (current_database()='luna_s3d_expense_seed_20261030'
      and (select system_identifier=7703584262823354421 from pg_catalog.pg_control_system()))
    or (current_database()='luna_s3d_review_s1c_20261102'
      and (select system_identifier=7703612928994820137 from pg_catalog.pg_control_system()))
    or (current_database()='luna_s3d_review_cert175c_20261102'
      and (select system_identifier=7703612928994820137 from pg_catalog.pg_control_system())))
  and (select system_identifier<>7702716698122952755 from pg_catalog.pg_control_system())
  and current_user='postgres',
  'C1-C7 negative mutations are restricted to the isolated PostgreSQL 17 clean replay');

create function pg_temp.c1c7_definition_is_rejected(target_function regprocedure,replacement_definition text)
returns boolean language plpgsql security definer set search_path=''
as $function$
declare original_definition text; accepted boolean;
begin
  if not rcss_resolution.resolution_boundary_intact() then return false; end if;
  original_definition:=pg_catalog.pg_get_functiondef(target_function);
  execute replacement_definition;
  begin
    accepted:=rcss_resolution.resolution_boundary_intact();
  exception when others then
    accepted:=true;
  end;
  execute original_definition;
  return not accepted and rcss_resolution.resolution_boundary_intact();
exception when others then
  if original_definition is not null then execute original_definition; end if;
  return false;
end
$function$;
revoke all on function pg_temp.c1c7_definition_is_rejected(regprocedure,text) from public;

create function pg_temp.ck19_mutant_is_rejected(expression_text text,not_valid boolean default false)
returns boolean
language plpgsql security definer set search_path = '' as $function$
declare message text; detail_text text; add_sql text;
begin
  begin
    alter table public.shop_session_close_exceptions
      drop constraint shop_session_close_exceptions_ck19;
    if expression_text is not null then
      add_sql := format(
        'alter table public.shop_session_close_exceptions add constraint shop_session_close_exceptions_ck19 check (%s)%s',
        expression_text,
        case when not_valid then ' not valid' else '' end
      );
      execute add_sql;
    end if;
    perform private.assert_required_check_semantics();
    raise exception 'ck19_test_checker_accepted_mutant';
  exception when others then
    get stacked diagnostics message = message_text;
    if message = 'ck19_test_checker_accepted_mutant' then
      return false;
    end if;
    get stacked diagnostics detail_text = pg_exception_detail;
    return message = 'closing_regime_capabilities_incomplete'
      and detail_text like 'close_evidence_check_%:CK19';
  end;
end;
$function$;
revoke all on function pg_temp.ck19_mutant_is_rejected(text,boolean) from public;

create temp table ck19_reference (like public.shop_session_close_exceptions);
alter table pg_temp.ck19_reference add constraint ck19_reference_check check (
  (note IS NULL OR (length(note) >= 1 AND length(note) <= 200 AND note !~ '[[:cntrl:]]' AND note !~ '[0-9]{13,}'))
  AND authorizing_role = 'owner'::public.shop_role
);

select is(
  (select pg_catalog.pg_get_expr(conbin, conrelid) from pg_catalog.pg_constraint
   where conrelid = 'pg_temp.ck19_reference'::regclass and conname = 'ck19_reference_check'),
  (select pg_catalog.pg_get_expr(conbin, conrelid) from pg_catalog.pg_constraint
   where conrelid = 'public.shop_session_close_exceptions'::regclass
     and conname = 'shop_session_close_exceptions_ck19'),
  'live CK19 deparse matches the approved manifest expression'
);
select is(
  (select conbin::text from pg_catalog.pg_constraint
   where conrelid = 'pg_temp.ck19_reference'::regclass and conname = 'ck19_reference_check'),
  (select conbin::text from pg_catalog.pg_constraint
   where conrelid = 'public.shop_session_close_exceptions'::regclass
     and conname = 'shop_session_close_exceptions_ck19'),
  'live CK19 operator/type/cast tree matches the normalized canonical expression'
);
select ok((
  with note_values(note) as (
    select null::text
    union all select repeat('x', n) from generate_series(0, 201) n
    union all values (E'control\001character'::text), ('123456789012'::text), ('1234567890123'::text)
  ), roles(authorizing_role) as (
    values ('owner'::public.shop_role), ('worker'::public.shop_role)
  ), comparisons as (
    select
      ((n.note is null or (length(n.note) >= 1 and length(n.note) <= 200
        and n.note !~ '[[:cntrl:]]' and n.note !~ '[0-9]{13,}'))
        and r.authorizing_role = 'owner'::public.shop_role) as original_expression,
      ((n.note is null or (length(n.note) between 1 and 200
        and n.note !~ '[[:cntrl:]]' and n.note !~ '[0-9]{13,}'))
        and r.authorizing_role = 'owner'::public.shop_role) as approved_expression
    from note_values n cross join roles r
  )
  select bool_and(original_expression is not distinct from approved_expression)
  from comparisons
), 'original and approved CK19 expressions agree across null, 0–201 lengths, regex boundaries, and both roles');
select lives_ok('select private.assert_required_check_semantics()',
  'capability checker accepts approved CK19 and its PostgreSQL deparsed representation');

select ok(pg_temp.ck19_mutant_is_rejected(
  'note IS NULL OR length(note) <= 200 AND authorizing_role = ''owner''::public.shop_role'),
  'checker rejects genuinely weakened CK19');
select ok(pg_temp.ck19_mutant_is_rejected('true'),
  'checker rejects a trivially true CK19');
select ok(pg_temp.ck19_mutant_is_rejected(
  'note IS NULL OR length(note) <= 200 AND authorizing_role = ''owner''::public.shop_role AND reason_code IS NOT NULL'),
  'checker rejects a constraint protecting the wrong columns or condition');
select ok(pg_temp.ck19_mutant_is_rejected(
  '(note IS NULL OR (length(note) BETWEEN 1 AND 200 AND note !~ ''[[:cntrl:]]'' AND note !~ ''[0-9]{13,}'')) AND authorizing_role = ''owner''::public.shop_role',
  true),
  'checker rejects an unvalidated CK19');

select ok(pg_temp.ck19_mutant_is_rejected(
  '(note IS NULL OR (length(note) > 1 AND length(note) <= 200 AND note !~ ''[[:cntrl:]]'' AND note !~ ''[0-9]{13,}'')) AND authorizing_role = ''owner''::public.shop_role'),
  'checker rejects a changed inclusive lower-bound operator');
select ok(pg_temp.ck19_mutant_is_rejected(
  '(note IS NULL OR (length(note) >= 1 AND length(note) <= 200 AND note !~ ''[[:cntrl:]]'' AND note !~ ''[0-9]{12,}'')) AND authorizing_role = ''owner''::public.shop_role'),
  'checker rejects a changed numeric-redaction threshold');
select ok(pg_temp.ck19_mutant_is_rejected(
  '(note IS NULL OR (length(note) >= 1 AND length(note) <= 200 AND note !~ ''[[:cntrl:]]'' AND note !~ ''[0-9]{13,}'')) AND authorizing_role::text = ''owner''::text'),
  'checker rejects an altered role cast and comparison operator');
select ok(pg_temp.ck19_mutant_is_rejected(
  '(note IS NOT NULL AND length(note) >= 1 AND length(note) <= 200 AND note !~ ''[[:cntrl:]]'' AND note !~ ''[0-9]{13,}'') AND authorizing_role = ''owner''::public.shop_role'),
  'checker rejects changed NULL semantics');

select ok(pg_temp.ck19_mutant_is_rejected(null),
  'checker rejects missing CK19');

-- N-1: restoring only the pre-Sprint-1C cost-required member must fail the
-- newly pinned 69-function fingerprint.
create function pg_temp.c1c7_old_inventory_member_rejected()
returns boolean language plpgsql security definer set search_path=''
as $function$
declare original_definition text; replacement_definition text; accepted boolean;
begin
  if not rcss_resolution.resolution_boundary_intact() then return false; end if;
  original_definition:=pg_catalog.pg_get_functiondef('private.assert_inventory_source(uuid,uuid)'::regprocedure);
  replacement_definition:=pg_catalog.replace(original_definition,
    '-- An absent purchase_line_costs row means explicitly unknown acquisition cost.',
    'if op.operation_type=''purchase.record'' and (select count(*) from public.purchase_line_costs c join public.purchase_lines l on l.shop_id=c.shop_id and l.id=c.purchase_line_id join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation)<>(select count(*) from public.purchase_lines l join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation) then raise exception ''purchase lines require costs'' using errcode=''23514''; end if;');
  if replacement_definition=original_definition then return false; end if;
  execute replacement_definition;
  accepted:=rcss_resolution.resolution_boundary_intact();
  execute original_definition;
  return not accepted and rcss_resolution.resolution_boundary_intact();
exception when others then
  if original_definition is not null then execute original_definition; end if;
  return false;
end
$function$;
revoke all on function pg_temp.c1c7_old_inventory_member_rejected() from public;
select ok(pg_temp.c1c7_old_inventory_member_rejected(),
  'N-1 rejects the old pre-Sprint-1C assert_inventory_source graph member');

-- N-2: a trivial replacement for a pinned member is rejected.
select ok(pg_temp.c1c7_definition_is_rejected(
  'private.assert_inventory_source(uuid,uuid)'::regprocedure,
  $replacement$create or replace function private.assert_inventory_source(target_shop uuid,target_operation uuid) returns void language plpgsql security definer set search_path='' as $function$ begin return; end $function$$replacement$),
  'N-2 rejects a trivial member definition');

-- N-3: an unrelated integrity member cannot be changed under the repinned graph.
select ok(pg_temp.c1c7_definition_is_rejected(
  'private.assert_cash_operation(uuid,uuid)'::regprocedure,
  $replacement$create or replace function private.assert_cash_operation(target_shop uuid,target_operation uuid) returns void language plpgsql security definer set search_path='' as $function$ begin return; end $function$$replacement$),
  'N-3 rejects an unexpected pinned member change');

-- N-4: entry-point ownership is part of the boundary contract.
create function pg_temp.c1c7_owner_change_is_rejected()
returns boolean language plpgsql security definer set search_path=''
as $function$
declare rejected boolean:=false; had_create boolean:=has_schema_privilege('service_role','public','create');
begin
  if not rcss_resolution.resolution_boundary_intact() then return false; end if;
  if not had_create then execute 'grant create on schema public to service_role'; end if;
  execute 'alter function public.owner_resolution_subject(uuid,text,uuid) owner to service_role';
  rejected:=not rcss_resolution.resolution_boundary_intact();
  execute 'alter function public.owner_resolution_subject(uuid,text,uuid) owner to postgres';
  execute 'revoke all on function public.owner_resolution_subject(uuid,text,uuid) from public,anon,authenticated,service_role';
  execute 'grant execute on function public.owner_resolution_subject(uuid,text,uuid) to authenticated';
  if not had_create then execute 'revoke create on schema public from service_role'; end if;
  return rejected and rcss_resolution.resolution_boundary_intact();
exception when others then
  execute 'alter function public.owner_resolution_subject(uuid,text,uuid) owner to postgres';
  execute 'revoke all on function public.owner_resolution_subject(uuid,text,uuid) from public,anon,authenticated,service_role';
  execute 'grant execute on function public.owner_resolution_subject(uuid,text,uuid) to authenticated';
  if not had_create then execute 'revoke create on schema public from service_role'; end if;
  return false;
end
$function$;
revoke all on function pg_temp.c1c7_owner_change_is_rejected() from public;
select ok(pg_temp.c1c7_owner_change_is_rejected(),'N-4 rejects an entry-point ownership change');

-- N-5: SECURITY DEFINER and fixed search_path metadata are preserved.
select ok(pg_temp.c1c7_definition_is_rejected(
  'private.assert_inventory_source(uuid,uuid)'::regprocedure,
  replace(pg_catalog.pg_get_functiondef('private.assert_inventory_source(uuid,uuid)'::regprocedure),
    $old$SET search_path TO ''$old$, $new$SET search_path TO 'public'$new$)),
  'N-5 rejects a widened member search_path/security definition');
select ok(pg_temp.c1c7_definition_is_rejected(
  'private.assert_inventory_source(uuid,uuid)'::regprocedure,
  replace(pg_catalog.pg_get_functiondef('private.assert_inventory_source(uuid,uuid)'::regprocedure),
    'SECURITY DEFINER','SECURITY INVOKER')),
  'N-5 rejects a SECURITY DEFINER to SECURITY INVOKER change');

-- N-6: the checker rejects unexpected callable overloads in the writer API.
select ok(rcss_resolution.resolution_boundary_intact(),'N-6 positive control: intact graph is accepted before overload mutation');
create function public.resolution_verify(text) returns boolean language sql immutable set search_path='' as $$ select true $$;
revoke all on function public.resolution_verify(text) from public,anon,authenticated,service_role;
grant execute on function public.resolution_verify(text) to rcss_resolution_writer;
select ok(not rcss_resolution.resolution_boundary_intact(),'N-6 rejects an unexpected callable writer overload');
drop function public.resolution_verify(text);
select ok(rcss_resolution.resolution_boundary_intact(),'N-6 restoring callable set restores the intact graph');

-- N-7: resolution schema ACLs are inspected by the boundary checker.
select ok(rcss_resolution.resolution_boundary_intact(),'N-7 positive control: intact graph is accepted before ACL mutation');
set local role rcss_resolution_writer;
grant execute on function rcss_resolution.resolution_append(jsonb,jsonb,uuid[]) to anon;
reset role;
select ok(not rcss_resolution.resolution_boundary_intact(),'N-7 rejects widened resolution-function EXECUTE privileges');
set local role rcss_resolution_writer;
revoke execute on function rcss_resolution.resolution_append(jsonb,jsonb,uuid[]) from anon;
reset role;
select ok(rcss_resolution.resolution_boundary_intact(),'N-7 restoring the ACL restores the intact graph');

-- N-8 is the only role mutation; the enclosing suite transaction rolls it
-- back. This suite is guarded above to a dedicated cluster.
select ok(rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)
  and rcss_resolution.resolution_boundary_intact(),'N-8 positive control: canonical role graph is intact before membership mutation');
grant rcss_resolution_writer to anon;
select ok(not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)
  and not rcss_resolution.resolution_boundary_intact(),'N-8 rejects an unexpected writer-role membership');
revoke rcss_resolution_writer from anon;
select ok(rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)
  and rcss_resolution.resolution_boundary_intact(),'N-8 restores the canonical role graph after its negative proof');

-- Private function owners and ACLs are not inspected by the current checker;
-- N-9 therefore mutates the pinned graph member whose body hash is enforced.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('99000000-0000-4000-8000-000000000001','authenticated','authenticated','n9-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values('99100000-0000-4000-8000-000000000001','C1-C7 N-9 activation proof');
insert into public.shop_memberships(id,shop_id,user_id,role)
values('99200000-0000-4000-8000-000000000001','99100000-0000-4000-8000-000000000001','99000000-0000-4000-8000-000000000001','owner');
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select public.enable_closing_regime_activation('s3a-c1c7-n9','99000000-0000-4000-8000-000000000001')$$,
  'N-9 positive control: valid active Owner can activate the canonical closing regime');
reset role;
-- N-9 mutates a pinned member, proves boundary rejection, then proves the
-- capability activation refusal using the same valid Owner and shop.
create function pg_temp.c1c7_weakened_activation_rejected()
returns boolean language plpgsql security definer set search_path=''
as $function$
declare original_definition text; rejected boolean:=false; error_message text;
begin
  if not rcss_resolution.resolution_boundary_intact() then return false; end if;
  original_definition:=pg_catalog.pg_get_functiondef('private.assert_inventory_source(uuid,uuid)'::regprocedure);
  execute $mutant$create or replace function private.assert_inventory_source(target_shop uuid,target_operation uuid) returns void language plpgsql security definer set search_path='' as $body$ begin return; end $body$$mutant$;
  rejected:=not rcss_resolution.resolution_boundary_intact();
  if not rejected then execute original_definition; return false; end if;
  begin
    perform private.assert_sprint13_3_capabilities();
  exception when others then
    get stacked diagnostics error_message=message_text;
    rejected:=error_message='sprint13_3_capabilities_incomplete';
  end;
  execute original_definition;
  return rejected and rcss_resolution.resolution_boundary_intact();
exception when others then
  if original_definition is not null then execute original_definition; end if;
  return false;
end
$function$;
revoke all on function pg_temp.c1c7_weakened_activation_rejected() from public;
grant execute on function pg_temp.c1c7_weakened_activation_rejected() to service_role;
set local role service_role;
select ok(pg_temp.c1c7_weakened_activation_rejected(),
  'N-9 rejects activation capability proof when a pinned member is weakened and restores the exact definition');
reset role;

select ok(rcss_resolution.resolution_boundary_intact(),
  'N-9 restoration positive control confirms the approved boundary is intact');

-- Coverage limitation: private-function owner and ACL properties are not
-- inspected by resolution_boundary_intact(); do not treat those as enforced.

select * from finish();
rollback;
