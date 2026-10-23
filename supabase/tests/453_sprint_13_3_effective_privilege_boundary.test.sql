begin;
select no_plan();

select is(rcss_resolution.resolution_boundary_intact(),true,'the PostgreSQL 17 role and capability manifest matches the reviewed baseline');
select lives_ok($$select rcss_resolution.assert_writer_privilege_graph()$$,'migration privilege assertion accepts the actual platform grant shape');
revoke rcss_resolution_writer from postgres;
grant rcss_resolution_writer to postgres with inherit false, set false;
select is(rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid),false,
  'C4-PG17-1 rejects an unexpected missing SET option on the explicit postgres grant');
revoke rcss_resolution_writer from postgres;
grant rcss_resolution_writer to postgres with inherit true, set true;
select is(rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid),false,
  'C4-PG17-1 rejects unexpected INHERIT on the explicit postgres grant');
revoke rcss_resolution_writer from postgres;
grant rcss_resolution_writer to postgres with admin false, inherit false, set true;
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
