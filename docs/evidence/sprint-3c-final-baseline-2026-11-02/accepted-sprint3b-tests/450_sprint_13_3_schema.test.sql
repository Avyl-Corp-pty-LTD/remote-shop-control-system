begin;
select no_plan();

select lives_ok($$select rcss_resolution.assert_writer_membership_shape()$$,
  'the exact PostgreSQL 17 creator row plus explicit SET row passes C-4');
select ok((select count(*)=2 from pg_auth_members m
  where m.roleid='rcss_resolution_writer'::regrole or m.member='rcss_resolution_writer'::regrole),
  'C-4 enumerates exactly two membership rows involving the writer');
select ok(exists(select 1 from pg_auth_members m where m.roleid='rcss_resolution_writer'::regrole
    and m.member='postgres'::regrole and m.grantor='supabase_admin'::regrole
    and m.admin_option and not m.inherit_option and not m.set_option)
  and exists(select 1 from pg_auth_members m where m.roleid='rcss_resolution_writer'::regrole
    and m.member='postgres'::regrole and m.grantor='postgres'::regrole
    and not m.admin_option and not m.inherit_option and m.set_option),
  'the exact grantor, member, ADMIN, INHERIT and SET tuple is pinned');
select ok(pg_has_role('postgres','rcss_resolution_writer','SET')
  and not pg_has_role('postgres','rcss_resolution_writer','USAGE')
  and not exists(select 1 from pg_roles r where r.oid<>'rcss_resolution_writer'::regrole
    and (pg_has_role('rcss_resolution_writer',r.oid,'SET') or pg_has_role('rcss_resolution_writer',r.oid,'USAGE'))),
  'effective role switching and inheritance match the reviewed writer context');
select ok((select not rolcanlogin and not rolsuper and not rolcreatedb and not rolcreaterole
    and not rolreplication and not rolbypassrls and not rolinherit
  from pg_roles where oid='rcss_resolution_writer'::regrole),
  'writer attributes remain strictly restricted');
select ok(not has_schema_privilege('rcss_resolution_writer','private','USAGE')
  and not has_schema_privilege('rcss_resolution_writer','public','CREATE')
  and not has_database_privilege('rcss_resolution_writer',current_database(),'CREATE'),
  'writer cannot enter private helpers or create database objects');
select ok(not has_function_privilege('rcss_resolution_writer','private.sale_refund_complete(uuid,uuid,uuid,text)','EXECUTE')
  and not has_function_privilege('rcss_resolution_writer','private.sale_refund_transition(uuid,uuid,uuid,text,text)','EXECUTE'),
  'writer cannot execute private financial refund helpers');
select ok(not has_table_privilege('rcss_resolution_writer','public.sales','INSERT')
  and not has_table_privilege('rcss_resolution_writer','public.cash_movements','INSERT')
  and not has_table_privilege('rcss_resolution_writer','public.inventory_movements','INSERT')
  and not has_table_privilege('rcss_resolution_writer','private.sale_refund_payouts','INSERT'),
  'writer has no direct financial or inventory write authority');
select ok((select count(*)=5 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='rcss_resolution' and c.relkind='r' and c.relrowsecurity and c.relforcerowsecurity),
  'all five resolution tables force row level security');
select ok(not exists(select 1 from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='rcss_resolution' and (p.polcmd<>'a' or p.polroles<>array['rcss_resolution_writer'::regrole::oid] or p.polqual is not null)),
  'resolution tables expose only writer-scoped INSERT policies');
select ok(not exists(select 1 from pg_roles r cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p(priv)
    where r.rolname in ('anon','authenticated','service_role')
      and exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='rcss_resolution' and has_table_privilege(r.rolname,c.oid,p.priv))),
  'API roles have no direct resolution-table privileges');
select ok(to_regprocedure('rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)') is not null
  and (select provolatile='s' and prosecdef and proconfig=array['search_path=""']::text[]
    from pg_proc where oid='rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)'::regprocedure)
  and has_function_privilege('rcss_resolution_writer',
    'rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)','EXECUTE'),
  'D8 count proof is a pinned stable definer reader available only to the restricted writer graph');
select ok(exists(select 1 from pg_constraint c join pg_class t on t.oid=c.conrelid
    join pg_namespace n on n.oid=t.relnamespace
   where n.nspname='rcss_resolution' and t.relname='resolution_dispositions' and c.contype='c'
     and pg_get_constraintdef(c.oid) like '%claim_matches_accepted_operation%'
     and pg_get_constraintdef(c.oid) like '%claim_tracked_by_operation%'
     and pg_get_constraintdef(c.oid) like '%canonical_operation_not_terminal%'
     and pg_get_constraintdef(c.oid) like '%operation_id_held_by_different_operation%'
     and pg_get_constraintdef(c.oid) like '%device_sequence_held_by_different_operation%'
     and pg_get_constraintdef(c.oid) like '%proof_operation_id IS NOT NULL%')
  and not exists(select 1 from pg_constraint c join pg_class t on t.oid=c.conrelid
    join pg_namespace n on n.oid=t.relnamespace
   where n.nspname='rcss_resolution' and t.relname='resolution_dispositions'
     and (pg_get_constraintdef(c.oid) like '%claim_operation_unresolved%'
       or pg_get_constraintdef(c.oid) like '%no_canonical_operation%')),
  'M-04: proof_operation_id is required only for frozen claim codes and the unsupported code is absent');

create role zz_sprint13_c4_member nologin;
grant rcss_resolution_writer to zz_sprint13_c4_member with inherit false, set false;
select ok(not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid),
  'an unexpected third membership row fails closed');
revoke rcss_resolution_writer from zz_sprint13_c4_member;
grant rcss_resolution_writer to zz_sprint13_c4_member with inherit false, set true;
select ok(not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)
  and pg_has_role('zz_sprint13_c4_member','rcss_resolution_writer','SET'),
  'an unexpected SET-capable member fails closed');
revoke rcss_resolution_writer from zz_sprint13_c4_member;
grant rcss_resolution_writer to zz_sprint13_c4_member with inherit true, set false;
select ok(not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)
  and pg_has_role('zz_sprint13_c4_member','rcss_resolution_writer','USAGE'),
  'an unexpected INHERIT-capable member fails closed');
revoke rcss_resolution_writer from zz_sprint13_c4_member;
grant rcss_resolution_writer to zz_sprint13_c4_member with admin option, inherit false, set false;
select ok(not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)
  and exists(select 1 from pg_auth_members where roleid='rcss_resolution_writer'::regrole
    and member='zz_sprint13_c4_member'::regrole and admin_option),
  'an unapproved ADMIN grant fails closed');
revoke rcss_resolution_writer from zz_sprint13_c4_member;
drop role zz_sprint13_c4_member;

select lives_ok($$select rcss_resolution.assert_writer_membership_shape()$$,
  'rollback-only membership mutations leave the approved graph intact');
select * from finish();
rollback;
