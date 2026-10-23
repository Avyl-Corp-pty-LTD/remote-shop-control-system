\set ON_ERROR_STOP on
begin;
do $safety$
begin
  if current_database()<>'postgres'
     or current_setting('server_version_num')::integer / 10000 <> 17
     or (select count(*) from supabase_migrations.schema_migrations) <> 111
     or not rcss_resolution.resolution_boundary_intact() then
    raise exception 'resolution_barrier_requires_verified_rcss_local_database';
  end if;
end
$safety$;
create or replace function public.sprint_13_3_test_barrier()
returns trigger language plpgsql security invoker set search_path=''
as $function$
begin
  if current_setting('avyl.test_resolution_barrier',true) in ('B1','B2','B3') then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'rcss-test-barrier:'||current_setting('avyl.test_resolution_barrier_key',true),0));
  end if;
  return new;
end
$function$;
revoke all on function public.sprint_13_3_test_barrier() from public,anon,authenticated,service_role;
drop trigger if exists zz_sprint_13_3_test_barrier on rcss_resolution.resolution_records;
drop trigger if exists zz_sprint_13_3_test_barrier on rcss_resolution.local_recovery_claims;
drop trigger if exists zz_sprint_13_3_test_barrier on rcss_resolution.resolution_dispositions;
create trigger zz_sprint_13_3_test_barrier before insert on rcss_resolution.resolution_records
for each row execute function public.sprint_13_3_test_barrier();
create trigger zz_sprint_13_3_test_barrier before insert on rcss_resolution.local_recovery_claims
for each row execute function public.sprint_13_3_test_barrier();
create trigger zz_sprint_13_3_test_barrier before insert on rcss_resolution.resolution_dispositions
for each row execute function public.sprint_13_3_test_barrier();
commit;
