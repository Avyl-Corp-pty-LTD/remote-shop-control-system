do $fixture_preflight$
begin
  if current_user<>'supabase_admin'
     or not exists(select 1 from pg_extension e join pg_namespace n on n.oid=e.extnamespace
       where e.extname='pg_net' and e.extversion='0.20.4' and n.nspname='extensions')
     or not exists(select 1 from pg_namespace where nspname='net')
     or not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
       where n.nspname='net' and c.relname='http_request_queue' and c.relkind in ('r','p'))
     or not exists(select 1 from pg_proc p where p.oid=to_regprocedure('net.http_delete(text,jsonb,jsonb,integer,jsonb)')
       and (p.proacl is null or exists(select 1 from aclexplode(p.proacl) acl
         where acl.grantee=0 and acl.privilege_type='EXECUTE'))) then
    raise exception 'sprint13_3_disposable_test_fixture_precondition_failed';
  end if;
end
$fixture_preflight$;

alter role authenticator set statement_timeout='8s';
alter role authenticator set lock_timeout='8s';
alter role authenticated set statement_timeout='8s';
alter role service_role set statement_timeout='8s';

do $fixture_postcondition$
begin
  if not exists(select 1 from pg_db_role_setting s join pg_roles r on r.oid=s.setrole
      where r.rolname='service_role' and s.setdatabase=0 and 'statement_timeout=8s'=any(s.setconfig))
     or not exists(select 1 from pg_db_role_setting s join pg_roles r on r.oid=s.setrole
      where r.rolname='authenticator' and s.setdatabase=0 and 'statement_timeout=8s'=any(s.setconfig)
        and 'lock_timeout=8s'=any(s.setconfig))
     or not exists(select 1 from pg_db_role_setting s join pg_roles r on r.oid=s.setrole
      where r.rolname='authenticated' and s.setdatabase=0 and 'statement_timeout=8s'=any(s.setconfig)) then
    raise exception 'sprint13_3_disposable_test_fixture_postcondition_failed';
  end if;
end
$fixture_postcondition$;
