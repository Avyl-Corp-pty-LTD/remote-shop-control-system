begin;

-- RC-4 V1 keeps the Sprint 11 FOR UPDATE writer unchanged. Only the exact
-- pre-finish fingerprint mismatch becomes a serialization/retry signal.
do $rc4_preconditions$
begin
  if not rcss_resolution.resolution_boundary_intact()
     or encode(extensions.digest(pg_get_functiondef('public.resolution_verify(jsonb)'::regprocedure),'sha256'),'hex')
       is distinct from '7b367b011e8648e66bff301498702b4f56f8bac448c36e5cdbff488e181b05f6'
     or rcss_resolution.resolution_boundary_manifest() is distinct from '7deb1902dc7ef0f985e4c7d721864a074cf08f663a1fbc19aeaa59b4e96c9980' then
    raise exception 'sprint_13_3j_rc4_source_baseline_mismatch' using errcode='P0001';
  end if;
end
$rc4_preconditions$;

grant create on schema public to rcss_resolution_writer;
set local role rcss_resolution_writer;
do $rc4_repin_verify$
declare definition text; old_block text; new_block text;
begin
  definition:=pg_catalog.pg_get_functiondef('public.resolution_verify(jsonb)'::regprocedure);
  old_block:=$old$if not rcss_resolution.assert_resolution_record(shop,rid) then
    raise exception 'resolution_record_pre_finish_invalid' using errcode='23514';
  end if;$old$;
  new_block:=$new$if not rcss_resolution.assert_resolution_record(shop,rid) then
    if (rcss_resolution.resolution_snapshot(shop,subject_kind,subject)->>'fingerprint') is distinct from (snap->>'fingerprint') then raise exception 'resolution_concurrent_canonical_state_changed' using errcode='40001'; end if;
    raise exception 'resolution_record_pre_finish_invalid' using errcode='23514';
  end if;$new$;
  if pg_catalog.length(definition)-pg_catalog.length(pg_catalog.replace(definition,old_block,''))
       <>pg_catalog.length(old_block) then
    raise exception 'sprint_13_3j_rc4_verify_anchor_ambiguous' using errcode='P0001';
  end if;
  execute pg_catalog.replace(definition,old_block,new_block);
  definition:=pg_catalog.pg_get_functiondef('public.resolution_verify(jsonb)'::regprocedure);
  if pg_catalog.strpos(definition,'resolution_concurrent_canonical_state_changed')=0
     or pg_catalog.strpos(definition,'using errcode=''40001''')=0
     or pg_catalog.strpos(definition,'raise exception ''resolution_record_pre_finish_invalid'' using errcode=''23514''')=0 then
    raise exception 'sprint_13_3j_rc4_verify_signal_repin_failed' using errcode='P0001';
  end if;
end
$rc4_repin_verify$;
reset role;
-- Revoke under both local and hosted ACL grantors, then restore the owner
-- context before replacing the postgres-owned boundary manifest.
revoke create on schema public from rcss_resolution_writer;
set role pg_database_owner;
revoke create on schema public from rcss_resolution_writer;
reset role;
set role postgres;

-- The graph remains exact: the single reviewed RPC-body change is pinned to
-- this literal fingerprint. No runtime assertion or privilege predicate is
-- relaxed, and no live graph is dynamically blessed.
create or replace function rcss_resolution.resolution_boundary_manifest()
returns text language sql immutable security definer set search_path=''
as $function$
  select 'e03ff230fe9a7cbc98028dfb3e1c83a3b53482e9df52a4971eac49de7072d0db'
$function$;
revoke all on function rcss_resolution.resolution_boundary_manifest() from public,anon,authenticated,service_role;

do $rc4_postconditions$
declare definition text;
begin
  definition:=pg_catalog.pg_get_functiondef('public.resolution_verify(jsonb)'::regprocedure);
  if rcss_resolution.resolution_boundary_manifest() is distinct from 'e03ff230fe9a7cbc98028dfb3e1c83a3b53482e9df52a4971eac49de7072d0db'
     or not rcss_resolution.resolution_boundary_intact()
     or pg_catalog.pg_get_userbyid((select p.proowner from pg_catalog.pg_proc p where p.oid='public.resolution_verify(jsonb)'::regprocedure))<>'rcss_resolution_writer'
     or pg_catalog.array_position((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.resolution_verify(jsonb)'::regprocedure),'search_path=""') is null
     or pg_catalog.strpos(definition,'resolution_concurrent_canonical_state_changed')=0
     or pg_catalog.strpos(pg_catalog.pg_get_functiondef('public.stock_reconciliation_decide(jsonb)'::regprocedure),'order by p.id for update;')=0
     or pg_catalog.strpos(pg_catalog.pg_get_functiondef('public.stock_reconciliation_decide(jsonb)'::regprocedure),'for no key update')>0 then
    raise exception 'sprint_13_3j_rc4_postcondition_failed' using errcode='P0001';
  end if;
end
$rc4_postconditions$;

select private.assert_sprint13_3_capabilities();
select private.assert_closing_regime_capabilities();
commit;
