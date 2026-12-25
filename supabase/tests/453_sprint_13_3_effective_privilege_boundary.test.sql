begin;
select no_plan();

select is(rcss_resolution.resolution_boundary_intact(),true,'the PostgreSQL 17 role and capability manifest matches the reviewed baseline');
select lives_ok($$select rcss_resolution.assert_writer_privilege_graph()$$,'migration privilege assertion accepts the actual platform grant shape');
-- PostgreSQL rejects GRANT ... TO PUBLIC WITH GRANT OPTION, so test the
-- fail-closed ACL predicate text directly for both grantor and grant-option arms.
select ok(pg_catalog.strpos(pg_catalog.lower(pg_catalog.pg_get_functiondef(
  'rcss_resolution.resolution_boundary_intact()'::regprocedure)),'a.grantor<>')>0,
  'the ACL boundary rejects PUBLIC EXECUTE entries from any unapproved grantor');
select ok(pg_catalog.strpos(pg_catalog.lower(pg_catalog.pg_get_functiondef(
  'rcss_resolution.resolution_boundary_intact()'::regprocedure)),'a.is_grantable')>0,
  'the ACL boundary rejects a grantable PUBLIC EXECUTE ACL entry');

-- Supabase's hosted pg_net 0.20.4 may grant exactly these two extension
-- functions to PUBLIC. Reproduce the hosted grant owner and verify that only
-- this exact, pinned platform difference is admitted.
set local role supabase_admin;
grant execute on function net.http_get(text,jsonb,jsonb,integer) to public;
grant execute on function net.http_post(text,jsonb,jsonb,jsonb,integer) to public;
reset role;
select ok(has_function_privilege('rcss_resolution_writer','net.http_get(text,jsonb,jsonb,integer)','execute')
  and has_function_privilege('rcss_resolution_writer','net.http_post(text,jsonb,jsonb,jsonb,integer)','execute'),
  'hosted pg_net grants reach the isolated writer only through the expected PUBLIC ACL');
select is(rcss_resolution.resolution_boundary_intact(),true,
  'C1-C7 accepts exactly the pinned Supabase pg_net 0.20.4 PUBLIC grant pair');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
  where n.nspname='net' and p.proname in ('http_get','http_post') and a.grantee=0
    and a.grantor='supabase_admin'::regrole and a.privilege_type='EXECUTE'),2::bigint,
  'the exception is limited to owner-granted EXECUTE on the two pg_net functions');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where p.oid>=16384 and p.prokind='f' and has_function_privilege('rcss_resolution_writer',p.oid,'execute')
    and has_schema_privilege('rcss_resolution_writer',n.oid,'usage')
    -- This checker contains the pg_net function names as catalog literals;
    -- it cannot call them, and its exact definition is already pinned above.
    and p.oid<>'rcss_resolution.resolution_boundary_intact()'::regprocedure
    -- The two platform functions are the exact PUBLIC-granted exception
    -- asserted above, not application functions subject to this scan.
    and p.oid not in (
      'net.http_get(text,jsonb,jsonb,integer)'::regprocedure,
      'net.http_post(text,jsonb,jsonb,jsonb,integer)'::regprocedure)
    and (position('EXECUTE ' in upper(pg_get_functiondef(p.oid)))>0
      or position('net.http_get(' in lower(pg_get_functiondef(p.oid)))>0
      or position('net.http_post(' in lower(pg_get_functiondef(p.oid)))>0)),0::bigint,
  'the writer-callable application function graph has no dynamic SQL or pg_net get/post call path');

set local role supabase_admin;
create function net.luna_unreviewed_capability_probe() returns integer
  language sql immutable set search_path='' as $$ select 1 $$;
grant execute on function net.luna_unreviewed_capability_probe() to public;
reset role;
select is(rcss_resolution.resolution_boundary_intact(),false,
  'an additional PUBLIC-callable function in net remains rejected');
set local role supabase_admin;
drop function net.luna_unreviewed_capability_probe();
reset role;
select is(rcss_resolution.resolution_boundary_intact(),true,
  'removing the unreviewed net function restores the exact approved graph');

revoke rcss_resolution_writer from postgres granted by postgres;
grant rcss_resolution_writer to postgres with inherit false, set false granted by postgres;
select is(rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid),false,
  'C4-PG17-1 rejects an unexpected missing SET option on the explicit postgres grant');
revoke rcss_resolution_writer from postgres granted by postgres;
grant rcss_resolution_writer to postgres with inherit true, set true granted by postgres;
select is(rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid),false,
  'C4-PG17-1 rejects unexpected INHERIT on the explicit postgres grant');
revoke rcss_resolution_writer from postgres granted by postgres;
grant rcss_resolution_writer to postgres with admin false, inherit false, set true granted by postgres;
select is(rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid),true,
  'restoring the exact SET-only postgres grant restores the approved C-4 shape');
create role sprint13_3_admin_member nologin;
grant rcss_resolution_writer to sprint13_3_admin_member with admin true, inherit false, set false;
select is(rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid),false,
  'C4-PG17-1 rejects an unapproved member with ADMIN authority to delegate writer membership');
revoke rcss_resolution_writer from sprint13_3_admin_member;
drop role sprint13_3_admin_member;
select is(has_function_privilege('rcss_resolution_writer','private.sale_refund_complete(uuid,uuid,uuid,text)'::regprocedure,'execute'),false,
  'restricted writer cannot execute the private refund financial helper');
select is(has_schema_privilege('rcss_resolution_writer','private','usage'),false,'restricted writer cannot resolve private helpers');
select is(has_table_privilege('rcss_resolution_writer','public.sales','insert'),false,'restricted writer cannot insert canonical sale facts');
select is(has_table_privilege('rcss_resolution_writer','public.cash_movements','insert'),false,'restricted writer cannot insert canonical cash facts');
select is(has_table_privilege('rcss_resolution_writer','public.inventory_movements','insert'),false,'restricted writer cannot insert canonical inventory facts');

create role sprint13_3_unreviewed_member nologin;
grant sprint13_3_unreviewed_member to rcss_resolution_writer with inherit true, set true;
select is(rcss_resolution.resolution_boundary_intact(),false,'an unexpected third membership fails C-4 closed');
revoke sprint13_3_unreviewed_member from rcss_resolution_writer;
drop role sprint13_3_unreviewed_member;
select is(rcss_resolution.resolution_boundary_intact(),true,'removing the unreviewed membership restores the pinned boundary');

grant usage on schema private to rcss_resolution_writer;
select is(rcss_resolution.resolution_boundary_intact(),false,'unexpected private schema usage fails C-1 and C-3');
revoke usage on schema private from rcss_resolution_writer;

grant select on public.sales to rcss_resolution_writer;
select is(rcss_resolution.resolution_boundary_intact(),false,'an unreviewed canonical relation privilege fails C-2');
revoke select on public.sales from rcss_resolution_writer;

create function public.sprint_13_3_unreviewed_probe() returns integer language sql as $$ select 1 $$;
select is(rcss_resolution.resolution_boundary_intact(),false,'a new PUBLIC-callable application function fails C-1');
revoke all on function public.sprint_13_3_unreviewed_probe() from public;
select is(rcss_resolution.resolution_boundary_intact(),true,'revoking PUBLIC restores the callable function set');
drop function public.sprint_13_3_unreviewed_probe();

alter function private.begin_operation(jsonb,text) set search_path=public;
select is(rcss_resolution.resolution_boundary_intact(),false,'changing a pinned kernel function fails C-7');
alter function private.begin_operation(jsonb,text) set search_path='';
select is(rcss_resolution.resolution_boundary_intact(),true,'restoring the pinned function definition restores C-7');

select * from finish();
rollback;
