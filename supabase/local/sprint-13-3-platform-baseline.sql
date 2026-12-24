-- Platform provisioning for an isolated Sprint 13.3 RCSS replay only.
-- Supabase normally provisions pg_net at init; plain PostgreSQL may not.
-- Accept only the reviewed pg_net 0.20.4-in-extensions shape and fail closed
-- on any other pre-existing installation. This preserves PUBLIC net rights
-- and does not claim to remove the F-NET capability.
do $preflight$
declare extension_version text; extension_schema text;
begin
  if current_user <> 'postgres' or to_regnamespace('extensions') is null then
    raise exception 'sprint13_3_platform_baseline_precondition_failed';
  end if;
  select e.extversion,n.nspname into extension_version,extension_schema
    from pg_extension e join pg_namespace n on n.oid=e.extnamespace where e.extname='pg_net';
  if extension_version is null then
    create extension pg_net with schema extensions;
  elsif extension_version <> '0.20.4' or extension_schema <> 'extensions' then
    raise exception 'sprint13_3_platform_pg_net_shape_unapproved';
  end if;
end
$preflight$;

-- Local disposable replay configuration for N-4. This is deliberately kept
-- out of migrations: hosted deployments must provision these finite limits
-- through their reviewed platform configuration before activation.
alter role authenticator set statement_timeout='8s';
alter role authenticator set lock_timeout='8s';
alter role authenticated set statement_timeout='8s';
alter role service_role set statement_timeout='8s';

-- Disposable pgTAP setup: Suite 453 must SET ROLE supabase_admin to model the
-- hosted pg_net grantor exactly. Keep this membership limited to the local
-- postgres test executor; it does not grant application roles any capability.
do $test_executor_role$
begin
  if current_user <> 'postgres' or to_regrole('supabase_admin') is null then
    raise exception 'sprint13_3_platform_test_executor_precondition_failed';
  end if;
  if not pg_catalog.pg_has_role('postgres','supabase_admin','SET') then
    execute 'grant supabase_admin to postgres with admin false, inherit false, set true';
  end if;
  if not pg_catalog.pg_has_role('postgres','supabase_admin','SET') then
    raise exception 'sprint13_3_platform_test_executor_set_role_unavailable';
  end if;
end
$test_executor_role$;

do $verify$
begin
  if not exists(select 1 from pg_extension e join pg_namespace n on n.oid=e.extnamespace
    where e.extname='pg_net' and e.extversion='0.20.4' and n.nspname='extensions')
     or not exists(select 1 from pg_namespace where nspname='net')
     or not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
       where n.nspname='net' and c.relname='http_request_queue' and c.relkind in ('r','p'))
     or not exists(select 1 from pg_proc p where p.oid=to_regprocedure('net.http_delete(text,jsonb,jsonb,integer,jsonb)')
       and (p.proacl is null or exists(select 1 from aclexplode(p.proacl) acl where acl.grantee=0 and acl.privilege_type='EXECUTE'))) then
    raise exception 'sprint13_3_platform_baseline_verification_failed';
  end if;
end
$verify$;
