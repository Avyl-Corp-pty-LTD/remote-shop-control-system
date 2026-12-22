-- LUNA hosted rehearsal / production prerequisite script.
-- Run only in the explicitly verified target project, as postgres, before migrations.
-- It changes role defaults only; it never inserts business data or migration history.
-- It fails closed if the hosted Supabase platform does not match the reviewed contract.

do $preflight$
declare
  pg_major integer;
  net_version text;
  net_schema text;
begin
  if current_user <> 'postgres' then
    raise exception 'luna_hosted_prerequisites_require_postgres';
  end if;

  select current_setting('server_version_num')::integer / 10000 into pg_major;
  if pg_major <> 17 then
    raise exception 'luna_hosted_postgres_major_unreviewed: %', pg_major;
  end if;

  if to_regnamespace('auth') is null
     or to_regnamespace('storage') is null
     or to_regnamespace('extensions') is null
     or to_regnamespace('vault') is null then
    raise exception 'luna_hosted_supabase_platform_schema_missing';
  end if;

  if not exists (select 1 from pg_roles where rolname = 'authenticator')
     or not exists (select 1 from pg_roles where rolname = 'authenticated')
     or not exists (select 1 from pg_roles where rolname = 'anon')
     or not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'luna_hosted_supabase_api_role_missing';
  end if;

  select e.extversion, n.nspname into net_version, net_schema
  from pg_extension e
  join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pg_net';
  if net_version is distinct from '0.20.4' or net_schema is distinct from 'extensions'
     or to_regnamespace('net') is null
     or to_regclass('net.http_request_queue') is null
     or to_regprocedure('net.http_delete(text,jsonb,jsonb,integer,jsonb)') is null then
    raise exception 'luna_hosted_pg_net_contract_unreviewed';
  end if;

  -- Vault 0.3.2 declares the 4-argument identity signature; the last three
  -- arguments have defaults, so calls with 1–3 arguments are valid even though
  -- to_regprocedure('vault.create_secret(text,text,text)') returns NULL.
  if not exists (
    select 1
    from pg_proc p
    where p.oid = to_regprocedure('vault.create_secret(text,text,text,uuid)')
      and p.pronargdefaults = 3
      and p.prorettype = 'uuid'::regtype
  ) then
    raise exception 'luna_hosted_vault_create_secret_unavailable';
  end if;

  alter role authenticator set statement_timeout = '8s';
  alter role authenticator set lock_timeout = '8s';
  alter role authenticated set statement_timeout = '8s';
  alter role service_role set statement_timeout = '8s';
end
$preflight$;

do $verify$
begin
  if (select setting from pg_settings where name = 'statement_timeout') is null then
    raise exception 'luna_hosted_session_timeout_verification_unavailable';
  end if;

  if not exists (
    select 1 from pg_db_role_setting s
    join pg_roles r on r.oid = s.setrole
    where r.rolname = 'authenticator'
      and s.setdatabase = 0
      and 'statement_timeout=8s' = any(s.setconfig)
      and 'lock_timeout=8s' = any(s.setconfig)
  ) or not exists (
    select 1 from pg_db_role_setting s
    join pg_roles r on r.oid = s.setrole
    where r.rolname = 'authenticated'
      and s.setdatabase = 0
      and 'statement_timeout=8s' = any(s.setconfig)
  ) or not exists (
    select 1 from pg_db_role_setting s
    join pg_roles r on r.oid = s.setrole
    where r.rolname = 'service_role'
      and s.setdatabase = 0
      and 'statement_timeout=8s' = any(s.setconfig)
  ) then
    raise exception 'luna_hosted_role_timeout_verification_failed';
  end if;
end
$verify$;
