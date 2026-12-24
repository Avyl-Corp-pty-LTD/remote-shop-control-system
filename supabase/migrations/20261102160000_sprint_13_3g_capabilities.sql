begin;

-- The one-row pin is produced by review from the exact W/K/R/C/T function
-- definitions in this migration. Updating any member requires re-pinning here.
create or replace function rcss_resolution.resolution_boundary_manifest()
returns text language sql immutable security definer set search_path=''
as $function$
  select 'b20901d84463e8791d237505c02100547f488f3bbed16b6d99855b4a3425732f'
$function$;
revoke all on function rcss_resolution.resolution_boundary_manifest() from public,anon,authenticated,service_role;

-- R7 recomputes the writer's effective catalog boundary. Hosted Supabase
-- pg_net 0.20.4 can expose exactly http_get/http_post through owner-granted
-- PUBLIC EXECUTE. Admit only that pinned extension pair; all other capability
-- additions remain fail-closed and the application writer has no dynamic SQL
-- or call path to those outbound-request functions.
create or replace function rcss_resolution.resolution_boundary_intact()
returns boolean language plpgsql stable security definer set search_path=''
as $function$
declare w oid:='rcss_resolution_writer'::regrole::oid; expected_functions oid[]; expected_count integer;
  actual_count integer; actual_functions oid[]; expected_callable_functions oid[]; hosted_pg_net_functions oid[]; hosted_callable_functions oid[];
  actual_fingerprint text; expected_fingerprint text; saved_search_path text;
begin
  expected_functions:=array[
    to_regprocedure('public.resolution_verify(jsonb)'),
    to_regprocedure('public.resolution_acknowledge(jsonb)'),
    to_regprocedure('public.resolution_withdraw(jsonb)'),
    to_regprocedure('public.recovery_claim_submit(jsonb)'),
    to_regprocedure('rcss_resolution.resolution_append(jsonb,jsonb,uuid[])'),
    to_regprocedure('rcss_resolution.resolution_begin(jsonb,text)'),
    to_regprocedure('rcss_resolution.resolution_finish(uuid,uuid,text,text,jsonb)'),
    to_regprocedure('rcss_resolution.resolution_lock_context(uuid,uuid)'),
    to_regprocedure('rcss_resolution.recovery_claim_lock_context(uuid,uuid,uuid[])'),
    to_regprocedure('rcss_resolution.resolution_snapshot(uuid,text,uuid)'),
    to_regprocedure('rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb)'),
    to_regprocedure('rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)'),
    to_regprocedure('rcss_resolution.resolution_residue_present(uuid,uuid)'),
    to_regprocedure('rcss_resolution.recovery_claim_snapshot(uuid,uuid,jsonb)'),
    to_regprocedure('rcss_resolution.assert_resolution_record(uuid,uuid)'),
    to_regprocedure('rcss_resolution.resolution_boundary_intact()'),
    to_regprocedure('rcss_resolution.resolution_guard_context(text,uuid,uuid,xid8)'),
    to_regprocedure('rcss_resolution.resolution_subject_eligible(uuid,text,uuid)'),
    to_regprocedure('net.check_worker_is_up()'),
    to_regprocedure('net._await_response(bigint)'),
    to_regprocedure('net._urlencode_string(character varying)'),
    to_regprocedure('net._encode_url_with_params_array(text,text[])'),
    to_regprocedure('net.worker_restart()'),
    to_regprocedure('net.wait_until_running()'),
    to_regprocedure('net.wake()'),
    to_regprocedure('net.http_delete(text,jsonb,jsonb,integer,jsonb)'),
    to_regprocedure('net._http_collect_response(bigint,boolean)'),
    to_regprocedure('net.http_collect_response(bigint,boolean)')
  ];
  expected_count:=cardinality(expected_functions);
  expected_fingerprint:=rcss_resolution.resolution_boundary_manifest();
  hosted_pg_net_functions:=array[
    to_regprocedure('net.http_get(text,jsonb,jsonb,integer)'),
    to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)')
  ];
  if expected_count<>28 or array_position(expected_functions,null) is not null
     or array_position(hosted_pg_net_functions,null) is not null then return false; end if;
  expected_callable_functions:=coalesce((select array_agg(distinct u.function_oid order by u.function_oid)
    from unnest(expected_functions) u(function_oid)),'{}'::oid[]);
  actual_functions:=coalesce((select array_agg(p.oid order by p.oid) from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace n on n.oid=p.pronamespace
       where p.oid>=16384 and has_function_privilege(w,p.oid,'EXECUTE')
         and has_schema_privilege(w,n.oid,'USAGE')),'{}'::oid[]);
  if actual_functions is distinct from expected_callable_functions then
    hosted_callable_functions:=coalesce((select array_agg(distinct u.function_oid order by u.function_oid)
      from unnest(expected_functions||hosted_pg_net_functions) u(function_oid)),'{}'::oid[]);
    if actual_functions is distinct from hosted_callable_functions
       or not exists(select 1 from pg_catalog.pg_extension e
          join pg_catalog.pg_namespace en on en.oid=e.extnamespace
         where e.extname='pg_net' and e.extversion='0.20.4' and en.nspname in ('extensions','net'))
       or exists(select 1 from unnest(hosted_pg_net_functions) h(function_oid)
          join pg_catalog.pg_proc p on p.oid=h.function_oid
         where p.proowner<>'supabase_admin'::regrole
           or not exists(select 1 from pg_catalog.pg_depend d
                join pg_catalog.pg_extension e on e.oid=d.refobjid
               where d.classid='pg_catalog.pg_proc'::regclass and d.objid=p.oid
                 and d.deptype='e' and e.extname='pg_net')
           or exists(select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
               where a.grantee=0 and a.privilege_type='EXECUTE'
                 and (a.grantor<>'supabase_admin'::regrole or a.is_grantable))
           or (p.oid=hosted_pg_net_functions[1] and
               encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') not in (
                 'a314aa28b0562dc66cc6816ef80ac8572f0f8dad52a2384436aead7f5773e391',
                 '7012c5582cd0ab8d38f546af6633ea3c531950fb009f07127b99f8a1640eac1a'))
           or (p.oid=hosted_pg_net_functions[2] and
               encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') not in (
                 '0f55d7f307a02151f2ced9329d5b5ac8274a7099254fed625aaaa2722764a39b',
                 'ee3ec5bc54158b60b6c4e3a966a07a33dc009788fad8f6b7480ad1c45acdfe78'))) then return false; end if;
  end if;
  expected_fingerprint:=rcss_resolution.resolution_boundary_manifest();

  -- pg_temp is a per-backend namespace created by TEMP-capable sessions (the
  -- reviewed PUBLIC TEMP baseline); it is not persistent schema USAGE/CREATE.
  -- C-1 still enumerates every callable function in it, so an unreviewed temp
  -- function fails closed. Permanent schemas remain exact under C-3.
  if exists(select 1 from pg_catalog.pg_namespace n where n.nspname not like 'pg_temp_%'
      and n.nspname not like 'pg_toast_temp_%'
      and has_schema_privilege(w,n.oid,'USAGE') is distinct from
        (n.nspname in ('public','pg_catalog','information_schema','net','rcss_resolution')))
     or exists(select 1 from pg_catalog.pg_namespace n where n.nspname not like 'pg_temp_%'
      and n.nspname not like 'pg_toast_temp_%' and has_schema_privilege(w,n.oid,'CREATE'))
     or has_database_privilege(w,current_database(),'CREATE') then return false; end if;


  -- PostgreSQL 17 adds MAINTAIN as a separate relation capability. The
  -- managed pg_net queue/response tables are the only reviewed ambient target.
  if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where c.oid>=16384 and c.relkind in ('r','p') and has_schema_privilege(w,n.oid,'USAGE')
        and has_table_privilege(w,c.oid,'MAINTAIN')
        and not (n.nspname='net' and c.relname in ('http_request_queue','_http_response')))
    then return false; end if;

  if not rcss_resolution.writer_membership_shape(w) then return false; end if;
  if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
       where c.oid>=16384 and n.nspname not like 'pg_temp_%' and n.nspname not like 'pg_toast_temp_%'
         and has_schema_privilege(w,n.oid,'USAGE') and c.relkind in ('r','p','v','m','f')
       and (case when n.nspname='net' and c.relname in ('http_request_queue','_http_response') then
           not (
             (has_table_privilege(w,c.oid,'SELECT') and has_table_privilege(w,c.oid,'INSERT')
               and has_table_privilege(w,c.oid,'UPDATE') and has_table_privilege(w,c.oid,'DELETE')
               and not has_table_privilege(w,c.oid,'TRUNCATE') and not has_table_privilege(w,c.oid,'REFERENCES')
               and not has_table_privilege(w,c.oid,'TRIGGER'))
             or (has_table_privilege(w,c.oid,'SELECT') and has_table_privilege(w,c.oid,'INSERT')
               and has_table_privilege(w,c.oid,'UPDATE') and has_table_privilege(w,c.oid,'DELETE')
               and has_table_privilege(w,c.oid,'TRUNCATE') and has_table_privilege(w,c.oid,'REFERENCES')
               and has_table_privilege(w,c.oid,'TRIGGER'))
           )
         when n.nspname='rcss_resolution' and c.relname in ('local_recovery_claims','local_recovery_claim_payloads',
             'resolution_records','resolution_dispositions','resolution_links') then
           not (has_table_privilege(w,c.oid,'INSERT') and not has_table_privilege(w,c.oid,'SELECT')
             and not has_table_privilege(w,c.oid,'UPDATE') and not has_table_privilege(w,c.oid,'DELETE')
             and not has_table_privilege(w,c.oid,'TRUNCATE') and not has_table_privilege(w,c.oid,'REFERENCES')
             and not has_table_privilege(w,c.oid,'TRIGGER'))
         else has_table_privilege(w,c.oid,'SELECT') or has_table_privilege(w,c.oid,'INSERT')
           or has_table_privilege(w,c.oid,'UPDATE') or has_table_privilege(w,c.oid,'DELETE')
           or has_table_privilege(w,c.oid,'TRUNCATE') or has_table_privilege(w,c.oid,'REFERENCES')
           or has_table_privilege(w,c.oid,'TRIGGER') end)) then return false; end if;
  if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where c.oid>=16384 and n.nspname='net' and c.relname='http_request_queue_id_seq'
        and not (has_sequence_privilege(w,c.oid,'USAGE') and has_sequence_privilege(w,c.oid,'SELECT')
          and has_sequence_privilege(w,c.oid,'UPDATE')))
     or exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where c.oid>=16384 and c.relkind='S' and n.nspname not like 'pg_temp_%'
        and n.nspname not like 'pg_toast_temp_%' and has_schema_privilege(w,n.oid,'USAGE')
        and not (n.nspname='net' and c.relname='http_request_queue_id_seq')
        and (has_sequence_privilege(w,c.oid,'USAGE') or has_sequence_privilege(w,c.oid,'SELECT')
          or has_sequence_privilege(w,c.oid,'UPDATE'))) then return false; end if;
  if (select count(*) from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='rcss_resolution' and c.relkind in ('r','p'))<>5
     or (select count(*) from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='net' and c.relname in ('http_request_queue','_http_response') and c.relkind in ('r','p'))<>2
     or not exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='net' and c.relname='http_request_queue_id_seq' and c.relkind='S') then return false; end if;
  if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
      where c.oid>=16384 and n.nspname not like 'pg_temp_%' and n.nspname not like 'pg_toast_temp_%'
        and has_schema_privilege(w,n.oid,'USAGE')
        and not ((n.nspname='net' and c.relname in ('http_request_queue','_http_response','http_request_queue_id_seq'))
          or (n.nspname='rcss_resolution' and c.relname in ('local_recovery_claims','local_recovery_claim_payloads',
            'resolution_records','resolution_dispositions','resolution_links')))
        and (has_column_privilege(w,c.oid,a.attnum,'SELECT') or has_column_privilege(w,c.oid,a.attnum,'INSERT')
          or has_column_privilege(w,c.oid,a.attnum,'UPDATE') or has_column_privilege(w,c.oid,a.attnum,'REFERENCES'))) then return false; end if;

  -- Column ACLs are explicit per-column grants in pg_attribute.attacl. Check
  -- the five resolution tables directly: table-level INSERT grants do not
  -- populate attacl and remain valid, while any explicit column grant fails.
  if exists(select 1 from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
      where n.nspname='rcss_resolution'
        and c.relname in ('local_recovery_claims','local_recovery_claim_payloads',
          'resolution_records','resolution_dispositions','resolution_links')
        and a.attacl is not null) then return false; end if;

  if (select count(*) from pg_catalog.pg_proc p where p.proowner=w)<>5
     or exists(select 1 from pg_catalog.pg_class c where c.relowner=w)
     or exists(select 1 from pg_catalog.pg_type t where t.typowner=w and t.typrelid=0)
     or exists(select 1 from pg_catalog.pg_namespace n where n.nspowner=w)
     or exists(select 1 from pg_catalog.pg_class c where c.relowner=w and c.relkind='S')
     or exists(select 1 from pg_catalog.pg_largeobject_metadata l where l.lomowner=w) then return false; end if;

  if exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where (n.nspname='rcss_resolution' or (n.nspname='public' and p.proname in
          ('resolution_verify','resolution_acknowledge','resolution_withdraw','recovery_claim_submit',
           'owner_resolution_subject','owner_local_recovery_claims_page','worker_resolution_observations')))
        and (p.proacl is null or p.proconfig is distinct from array['search_path=""']::text[]
          or (p.oid=any(expected_functions[1:18]) and not p.prosecdef)
          or (p.proname='guard_resolution_insert' and p.prosecdef)
          or (p.proowner not in ('postgres'::regrole,'rcss_resolution_writer'::regrole)))) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname='rcss_resolution' and p.oid>=16384 and
       ((p.proowner='rcss_resolution_writer'::regrole and p.proacl::text not in
          ('{rcss_resolution_writer=X/rcss_resolution_writer}','{rcss_resolution_writer=X/rcss_resolution_writer,authenticated=X/rcss_resolution_writer}'))
        or (p.proowner='postgres'::regrole and p.proacl::text not in
          ('{postgres=X/postgres}','{postgres=X/postgres,rcss_resolution_writer=X/postgres}')))) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
      where n.nspname='rcss_resolution' and p.proowner=w
        and ((p.proname='resolution_append' and p.proacl::text<>'{rcss_resolution_writer=X/rcss_resolution_writer}')
          or (p.proname<>'resolution_append' and p.proacl::text<>'{rcss_resolution_writer=X/rcss_resolution_writer,authenticated=X/rcss_resolution_writer}'))) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p where p.oid in
      ('public.resolution_verify(jsonb)'::regprocedure,'public.resolution_acknowledge(jsonb)'::regprocedure,
       'public.resolution_withdraw(jsonb)'::regprocedure,'public.recovery_claim_submit(jsonb)'::regprocedure)
      and (p.proowner<>'rcss_resolution_writer'::regrole
        or p.proacl::text<>'{rcss_resolution_writer=X/rcss_resolution_writer,authenticated=X/rcss_resolution_writer}')) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p where p.oid in
      ('public.owner_resolution_subject(uuid,text,uuid)'::regprocedure,
       'public.owner_local_recovery_claims_page(uuid,integer,jsonb)'::regprocedure,
       'public.worker_resolution_observations(uuid,uuid,uuid[])'::regprocedure)
      and (p.proowner<>'postgres'::regrole or p.proacl::text<>'{postgres=X/postgres,authenticated=X/postgres}')) then return false; end if;
  if exists(select 1 from pg_catalog.pg_proc p where p.oid=any(expected_functions[1:18])
      and p.proowner not in ('postgres'::regrole,'rcss_resolution_writer'::regrole)) then return false; end if;

  -- pg_get_functiondef and identity-argument rendering depend on the caller's
  -- search_path. Use pg_catalog only while producing the catalog fingerprint,
  -- then restore this function's pinned empty path before returning.
  saved_search_path:=current_setting('search_path');
  perform pg_catalog.set_config('search_path','pg_catalog',true);
  with pinned_functions as (
    select unnest(expected_functions[1:18]) oid
    union
    select p.oid from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
     where (n.nspname='private' and p.proname=any(array[
       'begin_operation','finish_operation','enroll_device_actor','preserve_revoked_operation','operation_result_json',
       'evaluate_operation_dependencies','operation_dependency_cycle','operation_origin_membership','operation_execution_policy',
       'operation_minimum_gate','run_operation_gate','offline_operation_eligible','parse_operation_envelope','operation_semantic_hash',
       'canonical_json_text','validate_canonical_keys','validate_operation_result_metadata','revoked_preservation_limit',
       'cash_payload_valid','expense_payload_v2_valid','parse_sale_payload_v1','parse_sale_payload_v2','parse_sale_payload_v3',
       'owner_operation_effect_risk','stock_count_line_decision_state','stock_operation_quantity_provenance',
       'contains_control_or_format','contains_id_like_digits','guard_operation_write','guard_operation_payload',
       'guard_operation_conflict','guard_operation_dependency','guard_device_identity','guard_device_actor',
       'reject_operation_truncate','check_operation_commit','assert_operation_commit','check_operation_sale_commit',
       'assert_operation_sale_commit','check_inventory_source','assert_inventory_source','check_cash_operation_commit',
       'assert_cash_operation','check_repayment_operation_commit','assert_repayment_operation','check_sale_correction_integrity',
       'assert_sale_correction_integrity']))
       or (n.nspname='rcss_resolution' and p.proname in
          ('guard_resolution_insert','reject_resolution_mutation','check_claim_payload_pair','check_resolution_record_commit'))
  ), graph_rows as (
    select n.nspname||'.'||p.proname||'('||pg_catalog.pg_get_function_identity_arguments(p.oid)||')' signature,
      encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') fingerprint
    from pinned_functions f join pg_catalog.pg_proc p on p.oid=f.oid
      join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  )
  select count(*),encode(extensions.digest(convert_to(string_agg(signature||':'||fingerprint,E'\n' order by signature),'UTF8'),'sha256'),'hex')
    into actual_count,actual_fingerprint from graph_rows;
  perform pg_catalog.set_config('search_path',saved_search_path,true);
  if actual_count<>69 or actual_fingerprint is distinct from expected_fingerprint then return false; end if;

  return true;
end
$function$;
revoke all on function rcss_resolution.resolution_boundary_intact() from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_boundary_intact() to rcss_resolution_writer;
grant execute on function rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb) to rcss_resolution_writer;
grant execute on function rcss_resolution.resolution_residue_present(uuid,uuid) to rcss_resolution_writer;
grant execute on function rcss_resolution.resolution_subject_eligible(uuid,text,uuid) to rcss_resolution_writer;

create or replace function rcss_resolution.assert_writer_privilege_graph()
returns void language plpgsql stable security definer set search_path=''
as $function$
begin
  if not rcss_resolution.resolution_boundary_intact() then
    raise exception 'rcss_resolution_writer_privilege_graph_invalid' using errcode='P0001';
  end if;
end
$function$;
revoke all on function rcss_resolution.assert_writer_privilege_graph() from public,anon,authenticated,service_role;

do $preflight$
begin
  if not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)
     or (select count(*) from private.evidence_kind_registry)<>7
     or to_regprocedure('public.owner_resolution_subject(uuid,text,uuid)') is null
     or to_regprocedure('public.worker_resolution_observations(uuid,uuid,uuid[])') is null then
    raise exception 'sprint_13_3g_precondition_failed';
  end if;
end
$preflight$;

-- R8 is the only writer-callable SECURITY DEFINER guard reader. Its internal
-- catalog lookups are fixed branches, not caller-selected SQL or dispatch.
create or replace function rcss_resolution.resolution_guard_context(p_table text,p_shop uuid,p_row uuid,p_xid xid8)
returns boolean language plpgsql stable security definer set search_path=''
as $function$
declare op_id uuid; expected_type text;
begin
  if p_table='resolution_records' then
    op_id:=p_row; expected_type:='resolution_record';
  elsif p_table='local_recovery_claims' then
    op_id:=p_row; expected_type:='recovery.claim_submit';
  elsif p_table='local_recovery_claim_payloads' then
    select c.submit_operation_id,'recovery.claim_submit' into op_id,expected_type
      from rcss_resolution.local_recovery_claims c
     where c.shop_id=p_shop and c.id=p_row and c.creation_xid=p_xid;
  elsif p_table in ('resolution_dispositions','resolution_links') then
    select r.operation_id,case r.record_kind when 'verify' then 'resolution.verify' when 'acknowledge' then 'resolution.acknowledge' else 'resolution.withdraw' end
      into op_id,expected_type from rcss_resolution.resolution_records r
     where r.shop_id=p_shop and r.id=p_row and r.creation_xid=p_xid;
  else
    return false;
  end if;
  return op_id is not null
    and current_setting('avyl.resolution_write',true)=p_shop::text||':'||op_id::text||':'||p_xid::text
    and p_xid=pg_catalog.pg_current_xact_id()
    and exists(select 1 from public.operations o where o.shop_id=p_shop and o.operation_id=op_id
      and ((expected_type='resolution_record' and o.operation_type in ('resolution.verify','resolution.acknowledge','resolution.withdraw'))
        or o.operation_type=expected_type)
      and o.state='claimed' and o.actor_user_id=auth.uid())
    and rcss_resolution.resolution_boundary_intact()
    and rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid);
end
$function$;
revoke all on function rcss_resolution.resolution_guard_context(text,uuid,uuid,xid8) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_guard_context(text,uuid,uuid,xid8) to rcss_resolution_writer;

create or replace function rcss_resolution.guard_resolution_insert()
returns trigger language plpgsql security invoker set search_path=''
as $function$
declare row_id uuid;
begin
  if current_user<>'rcss_resolution_writer' then raise exception 'resolution_writer_role_required' using errcode='42501'; end if;
  if tg_table_name='resolution_records' then row_id:=new.operation_id;
  elsif tg_table_name='local_recovery_claims' then row_id:=new.submit_operation_id;
  elsif tg_table_name='local_recovery_claim_payloads' then row_id:=new.claim_id;
  else row_id:=new.record_id;
  end if;
  if not rcss_resolution.resolution_guard_context(tg_table_name,new.shop_id,row_id,new.creation_xid) then
    raise exception 'resolution_transaction_authority_invalid' using errcode='42501';
  end if;
  return new;
end
$function$;
revoke all on function rcss_resolution.guard_resolution_insert() from public,anon,authenticated,service_role;

do $legacy_resolution_helpers$
begin
  if to_regprocedure('rcss_resolution.resolution_guard_context(uuid,uuid,text,xid8)') is not null then
    execute 'revoke all on function rcss_resolution.resolution_guard_context(uuid,uuid,text,xid8) from rcss_resolution_writer';
    execute 'drop function rcss_resolution.resolution_guard_context(uuid,uuid,text,xid8)';
  end if;
  if to_regprocedure('rcss_resolution.record_write_context(uuid,uuid,xid8)') is not null then
    execute 'revoke all on function rcss_resolution.record_write_context(uuid,uuid,xid8) from rcss_resolution_writer';
    execute 'drop function rcss_resolution.record_write_context(uuid,uuid,xid8)';
  end if;
  if to_regprocedure('rcss_resolution.claim_payload_write_context(uuid,uuid,xid8)') is not null then
    execute 'revoke all on function rcss_resolution.claim_payload_write_context(uuid,uuid,xid8) from rcss_resolution_writer';
    execute 'drop function rcss_resolution.claim_payload_write_context(uuid,uuid,xid8)';
  end if;
end
$legacy_resolution_helpers$;

-- Re-pin the versioned evidence contract at its central assertion. Regex
-- captures the existing hash for the exact signature, then replaces it with
-- the definition now installed by 13.3f.
do $evidence_repin$
declare source text; prior_hash text; current_hash text; signature_text text; needle text; offset_value integer; resolver_hash text; resolver_pin_match text[];
begin
  perform pg_catalog.set_config('search_path','',true);
  source:=pg_catalog.pg_get_functiondef('private.assert_evidence_capabilities()'::regprocedure);
  foreach signature_text in array array[
    'private.evidence_binding_valid(uuid)',
    'private.resolve_evidence_subject(text,uuid)',
    'public.create_evidence_upload_intent(uuid,text,uuid)'
  ] loop
    if signature_text='private.resolve_evidence_subject(text,uuid)' then
      -- The resolver also appears later in the role-audit list. Anchor to
      -- its VALUES tuple by including the opening tuple parenthesis, rather
      -- than matching the later signature-only occurrence.
      -- The resolver also appears later in the role-audit list. Anchor to
      -- its VALUES tuple here, including the opening tuple parenthesis, so
      -- the prior hash cannot be read from the later signature-only list.
      needle:='('||quote_literal(signature_text)||'::regprocedure,';
    else
      needle:=quote_literal(signature_text)||'::regprocedure,';
    end if;
    offset_value:=pg_catalog.strpos(source,needle);
    if offset_value=0 and signature_text='private.resolve_evidence_subject(text,uuid)' then
      -- The installed assertion may already use the reviewed direct resolver
      -- fingerprint form instead of the legacy VALUES tuple. Capture only that
      -- exact assertion shape; fail closed if neither anchor is present.
      resolver_pin_match:=pg_catalog.regexp_match(source,
        $pattern$private\.resolve_evidence_subject\(text,uuid\)'::regprocedure\).*?is distinct from '([0-9a-f]{64})' then$pattern$);
      prior_hash:=resolver_pin_match[1];
    elsif offset_value=0 then
      raise exception 'sprint_13_3_evidence_pin_missing:%',signature_text;
    else
      prior_hash:=pg_catalog.substr(source,offset_value+pg_catalog.length(needle)+1,64);
    end if;
    if prior_hash is null then raise exception 'sprint_13_3_evidence_pin_missing:%',signature_text; end if;
    current_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef(signature_text::regprocedure),'sha256'),'hex');
    if signature_text='private.resolve_evidence_subject(text,uuid)' then resolver_hash:=current_hash; end if;
    source:=pg_catalog.replace(source,prior_hash,current_hash);
  end loop;
  -- The legacy bulk pin query reports a stale resolver row after catalog
  -- replacement in this PostgreSQL build. Keep the resolver pinned with a
  -- direct assertion in the same capability function.
  source:=pg_catalog.replace(source,
    '    (''private.resolve_evidence_subject(text,uuid)''::regprocedure,'''||resolver_hash||'''),',
    '');
  source:=pg_catalog.replace(source,
    '  if found then'||E'\n    raise exception ''closing_regime_capabilities_incomplete'' using errcode=''P0001'',detail=''evidence_function_semantics_invalid:''||actual_fingerprint;'||E'\n  end if;',
    '  if found then raise exception ''closing_regime_capabilities_incomplete'' using errcode=''P0001'',detail=''evidence_function_semantics_invalid:''||actual_fingerprint; end if;'||E'\n  if encode(extensions.digest(pg_catalog.pg_get_functiondef(''private.resolve_evidence_subject(text,uuid)''::regprocedure),''sha256''),''hex'') is distinct from '''||resolver_hash||''' then raise exception ''closing_regime_capabilities_incomplete'' using errcode=''P0001'',detail=''evidence_function_semantics_invalid:resolver_fingerprint''; end if;');
  -- Force a fresh PL/pgSQL statement plan after the catalog fingerprint re-pin.
  source:=pg_catalog.replace(source,'select function_spec.function_oid::text into actual_fingerprint',
    'select function_spec.function_oid::text into actual_fingerprint /* 13.3 evidence re-pin */');
  execute source;
end
$evidence_repin$;

create function private.assert_sprint13_3_capabilities()
returns void language plpgsql security definer set search_path=''
as $function$
declare bad text[]:=array[]::text[]; writer oid:='rcss_resolution_writer'::regrole::oid;
begin
  if to_regprocedure('private.assert_closing_regime_capabilities()') is null
     or pg_catalog.strpos(pg_catalog.pg_get_functiondef(
       'private.assert_closing_regime_capabilities()'::regprocedure),
       'private.assert_sprint13_3_capabilities')=0 then
    bad:=array_append(bad,'Sprint 13.3 assertion is not chained into activation');
  end if;
  if not rcss_resolution.resolution_boundary_intact() then bad:=array_append(bad,'C1-C7 effective privilege graph'); end if;
  if not rcss_resolution.writer_membership_shape(writer) then bad:=array_append(bad,'C4 membership graph'); end if;
  begin
    perform rcss_resolution.assert_writer_privilege_graph();
  exception when others then
    bad:=array_append(bad,'C1-C7 writer privilege graph');
  end;
  if (select pg_get_userbyid(n.nspowner) from pg_namespace n where n.oid='rcss_resolution'::regnamespace)<>'postgres'
     or not has_schema_privilege(writer,'rcss_resolution','USAGE')
     or has_schema_privilege(writer,'rcss_resolution','CREATE')
     or has_schema_privilege(writer,'private','USAGE')
     or has_schema_privilege(writer,'public','CREATE')
     or has_database_privilege(writer,current_database(),'CREATE') then bad:=array_append(bad,'C3 schema boundary'); end if;
  if (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='rcss_resolution' and c.relkind='r' and c.relrowsecurity and c.relforcerowsecurity)<>5
     or exists(select 1 from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace
       where n.nspname='rcss_resolution' and (p.polcmd<>'a' or p.polroles<>array[writer] or p.polqual is not null)) then
    bad:=array_append(bad,'C2 RLS table boundary');
  end if;
  if has_table_privilege(writer,'public.sales','INSERT') or has_table_privilege(writer,'public.cash_movements','INSERT')
     or has_table_privilege(writer,'public.inventory_movements','INSERT')
     or has_database_privilege(writer,current_database(),'CREATE') then
    bad:=array_append(bad,'zero-effect financial boundary');
  end if;
  if not has_table_privilege(writer,'rcss_resolution.resolution_records','INSERT')
     or not has_table_privilege(writer,'rcss_resolution.resolution_dispositions','INSERT')
     or has_table_privilege(writer,'rcss_resolution.resolution_records','SELECT')
     or has_table_privilege(writer,'rcss_resolution.resolution_records','UPDATE')
     or has_table_privilege(writer,'rcss_resolution.resolution_records','DELETE') then
    bad:=array_append(bad,'C2 writer table privileges');
  end if;
  -- attacl stores column grants only. Table-level INSERT on the five append
  -- tables remains the approved shape; any column grant, including SELECT,
  -- is an independently reviewable deviation and fails closed.
  if exists(select 1 from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
     where n.nspname='rcss_resolution'
       and c.relname in ('resolution_records','resolution_dispositions','resolution_links',
         'local_recovery_claims','local_recovery_claim_payloads')
       and a.attacl is not null) then
    bad:=array_append(bad,'C2 unexpected column-level writer grant');
  end if;
  if exists(select 1 from pg_roles r cross join pg_class c join pg_namespace n on n.oid=c.relnamespace
      where r.rolname in ('anon','authenticated','service_role') and n.nspname='rcss_resolution'
      and has_table_privilege(r.rolname,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE')) then bad:=array_append(bad,'API direct table access'); end if;
  if cardinality(bad)>0 then raise exception 'sprint13_3_capabilities_incomplete' using errcode='P0001',detail=array_to_string(bad,','); end if;
end
$function$;
revoke all on function private.assert_sprint13_3_capabilities() from public,anon,authenticated,service_role;

-- Extend the existing cumulative activation choke point. Keep the previous
-- Sprint 13.2B assertions intact and append the Sprint 13.3 gate after them.
alter function private.assert_closing_regime_capabilities()
  rename to assert_closing_regime_capabilities_pre_sprint133;
create function private.assert_closing_regime_capabilities()
returns void language plpgsql security definer set search_path=''
as $function$
begin
  perform private.assert_closing_regime_capabilities_pre_sprint133();
  perform private.assert_sprint13_3_capabilities();
end
$function$;
revoke all on function private.assert_closing_regime_capabilities() from public,anon,authenticated;
grant execute on function private.assert_closing_regime_capabilities() to service_role;

-- 13.3 resolution state is exposed in the Owner Attention and Activity
-- read models without changing their parent risk, ordering, or canonical facts.
do $resolution_owner_integration$
declare source text; needle text; replacement text; fingerprint text; assertion text; hashes text[];
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure);
  needle:=$needle$      'childReasons',(case when o.state='awaiting_dependencies' then jsonb_build_array(jsonb_build_object('reasonCode','awaiting_dependencies','canonicalRef',jsonb_build_object('kind','shop_session','id',s.id),'severity','ACTION_REQUIRED')) else '[]'::jsonb end) ||
        (case when s.state='closing' and e.risk<>'NO_EXTERNAL_EFFECT' then jsonb_build_array(jsonb_build_object('reasonCode','closing_blocked_by_operation','canonicalRef',jsonb_build_object('kind','operation','id',o.operation_id,'sessionId',s.id),'severity','ACTION_REQUIRED')) else '[]'::jsonb end),$needle$;
  replacement:=$replacement$      'childReasons',(case when o.state='awaiting_dependencies' then jsonb_build_array(jsonb_build_object('reasonCode','awaiting_dependencies','canonicalRef',jsonb_build_object('kind','shop_session','id',s.id),'severity','ACTION_REQUIRED')) else '[]'::jsonb end) ||
        (case when s.state='closing' and e.risk<>'NO_EXTERNAL_EFFECT' then jsonb_build_array(jsonb_build_object('reasonCode','closing_blocked_by_operation','canonicalRef',jsonb_build_object('kind','operation','id',o.operation_id,'sessionId',s.id),'severity','ACTION_REQUIRED')) else '[]'::jsonb end) ||
        (case when exists(select 1 from rcss_resolution.resolution_records rr where rr.shop_id=o.shop_id and rr.subject_kind='operation' and rr.subject_operation_id=o.operation_id and rr.ack_active and rr.seq=(select max(x.seq) from rcss_resolution.resolution_records x where x.shop_id=o.shop_id and x.subject_kind='operation' and x.subject_operation_id=o.operation_id))
          then jsonb_build_array(jsonb_build_object('reasonCode','owner_acknowledged','canonicalRef',jsonb_build_object('kind','operation_resolution','id',(select rr.id from rcss_resolution.resolution_records rr where rr.shop_id=o.shop_id and rr.subject_kind='operation' and rr.subject_operation_id=o.operation_id order by rr.seq desc limit 1)),'severity','WARNING')) else '[]'::jsonb end) ||
        (case when exists(select 1 from rcss_resolution.resolution_dispositions d join rcss_resolution.resolution_records rr on rr.shop_id=d.shop_id and rr.id=d.record_id where rr.shop_id=o.shop_id and rr.subject_kind='operation' and rr.subject_operation_id=o.operation_id and rr.seq=(select max(x.seq) from rcss_resolution.resolution_records x where x.shop_id=o.shop_id and x.subject_kind='operation' and x.subject_operation_id=o.operation_id) and d.tier='verified')
          and exists(select 1 from rcss_resolution.resolution_dispositions d join rcss_resolution.resolution_records rr on rr.shop_id=d.shop_id and rr.id=d.record_id where rr.shop_id=o.shop_id and rr.subject_kind='operation' and rr.subject_operation_id=o.operation_id and rr.seq=(select max(x.seq) from rcss_resolution.resolution_records x where x.shop_id=o.shop_id and x.subject_kind='operation' and x.subject_operation_id=o.operation_id) and d.tier<>'verified')
          then jsonb_build_array(jsonb_build_object('reasonCode','partially_verified','canonicalRef',jsonb_build_object('kind','operation_resolution','id',(select rr.id from rcss_resolution.resolution_records rr where rr.shop_id=o.shop_id and rr.subject_kind='operation' and rr.subject_operation_id=o.operation_id order by rr.seq desc limit 1)),'severity','ACTION_REQUIRED')) else '[]'::jsonb end) ||
        (case when exists(select 1 from rcss_resolution.local_recovery_claims c cross join lateral (select rcss_resolution.resolution_snapshot(c.shop_id,'local_claim',c.id) snap) s_claim where c.shop_id=o.shop_id and c.original_operation_id=o.operation_id and not coalesce((s_claim.snap->>'latestCloses')::boolean,false))
          then jsonb_build_array(jsonb_build_object('reasonCode','device_claim_registered','canonicalRef',jsonb_build_object('kind','local_recovery_claim','id',(select c.id from rcss_resolution.local_recovery_claims c cross join lateral (select rcss_resolution.resolution_snapshot(c.shop_id,'local_claim',c.id) snap) s_claim where c.shop_id=o.shop_id and c.original_operation_id=o.operation_id and not coalesce((s_claim.snap->>'latestCloses')::boolean,false) order by c.recorded_at desc,c.id limit 1)),'severity','WARNING')) else '[]'::jsonb end),$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'sprint_13_3_attention_operation_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);

  needle:=$needle$      and not (o.state='rejected' and e.risk='NO_EXTERNAL_EFFECT')$needle$;
  replacement:=$replacement$      and not (o.state='rejected' and e.risk='NO_EXTERNAL_EFFECT')
      and not coalesce((select rr.closes_subject from rcss_resolution.resolution_records rr where rr.shop_id=o.shop_id and rr.subject_kind='operation' and rr.subject_operation_id=o.operation_id order by rr.seq desc limit 1),false)$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'sprint_13_3_attention_closure_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);

  needle:=$needle$  ), all_items as (select item from refund_items union all select item from op_items union all select item from cash_items$needle$;
  replacement:=$replacement$  ), claim_items as (
    select jsonb_build_object('attentionId','local_claim:'||c.id,'type',case when exists(select 1 from jsonb_array_elements(snap.snap->'rows') x where x->>'domain'<>'none') then 'C1' else 'A1' end,
      'severity',case when exists(select 1 from jsonb_array_elements(snap.snap->'rows') x where x->>'domain'<>'none') then 'CRITICAL' else 'ACTION_REQUIRED' end,
      'effectRisk','UNKNOWN_EFFECT','status','OPEN','openedAt',c.recorded_at,
      'canonicalRef',jsonb_build_object('kind','local_recovery_claim','id',c.id),
      'titleCode',case when exists(select 1 from jsonb_array_elements(snap.snap->'rows') x where x->>'domain'<>'none') then 'C1' else 'A1' end,
      'params',jsonb_build_object('reasonCode','operation_needs_attention','payloadVersion',c.payload_version),
      'childReasons','[]'::jsonb,'actionRoute','attention','quality','NEEDS_ATTENTION','sourceLatestAt',c.recorded_at) item
    from rcss_resolution.local_recovery_claims c
    cross join lateral (select rcss_resolution.resolution_snapshot(c.shop_id,'local_claim',c.id) snap) snap
    where c.shop_id=p_shop_id and not coalesce((snap.snap->>'latestCloses')::boolean,false)
      and not exists(select 1 from jsonb_array_elements(snap.snap->'rows') x where x->>'code'='claim_tracked_by_operation')
  ), all_items as (select item from claim_items union all select item from refund_items union all select item from op_items union all select item from cash_items$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'sprint_13_3_attention_claim_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;

  source:=pg_catalog.pg_get_functiondef('public.owner_activity_page(uuid,integer,jsonb)'::regprocedure);
  needle:=$needle$  ), picked as (select * from events order by at desc,id desc limit lim+1),$needle$;
  replacement:=$replacement$    union all (select * from (select r.recorded_at at,'operation_resolution.'||r.record_kind type,r.actor_role::text actor,
      jsonb_build_object('kind','operation_resolution','id',r.id) ref,'operation_resolution_recorded' summary,'resolution:'||r.id::text id
      from rcss_resolution.resolution_records r where r.shop_id=p_shop_id
        and (cursor_time is null or (r.recorded_at,'resolution:'||r.id::text)<(cursor_time,cursor_id))
      order by r.recorded_at desc,('resolution:'||r.id::text) desc limit lim+1) q)
    union all (select * from (select c.recorded_at at,'local_recovery.claim_registered' type,c.submitted_role::text actor,
      jsonb_build_object('kind','local_recovery_claim','id',c.id) ref,'local_recovery_claim_registered' summary,'local_claim:'||c.id::text id
      from rcss_resolution.local_recovery_claims c where c.shop_id=p_shop_id
        and (cursor_time is null or (c.recorded_at,'local_claim:'||c.id::text)<(cursor_time,cursor_id))
      order by c.recorded_at desc,('local_claim:'||c.id::text) desc limit lim+1) q)
  ), picked as (select * from events order by at desc,id desc limit lim+1),$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'sprint_13_3_activity_anchor_missing' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;

  fingerprint:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure),'sha256'),'hex');
  assertion:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  hashes:=regexp_match(assertion,$pattern$'public\.owner_attention_page\(uuid,integer,jsonb\)','([0-9a-f]{64})'$pattern$);
  if hashes is null then raise exception 'sprint_13_3_attention_capability_anchor_missing' using errcode='P0001'; end if;
  assertion:=pg_catalog.replace(assertion,hashes[1],fingerprint);
  if pg_catalog.strpos(assertion,fingerprint)=0 then raise exception 'sprint_13_3_attention_capability_repin_failed' using errcode='P0001'; end if;
  execute assertion;
end
$resolution_owner_integration$;

-- This reviewed fingerprint was captured from the exact 69-function graph in
-- the PostgreSQL 17 RCSS platform baseline (including pg_net 0.20.4). Keep it
-- literal: dynamically re-pinning the live environment would silently bless
-- a changed pg_net definition or any other unreviewed reachable body.
create or replace function rcss_resolution.resolution_boundary_manifest()
returns text language sql immutable security definer set search_path=''
as $function$
  select 'b20901d84463e8791d237505c02100547f488f3bbed16b6d99855b4a3425732f'
$function$;
revoke all on function rcss_resolution.resolution_boundary_manifest() from public,anon,authenticated,service_role;

-- The refund consumer discovery walks transitive references. Register the
-- new cumulative gate and the pre-Sprint-13.3 gate that it wraps; otherwise
-- migration replay correctly fails closed when suite 445 checks the catalog.
insert into private.refund_consumer_registry(consumer_signature,classification) values
  ('private.assert_closing_regime_capabilities_pre_sprint133()','canonical_writer'),
  ('private.assert_sprint13_3_capabilities()','canonical_writer')
on conflict(consumer_signature) do nothing;

select private.assert_sprint13_3_capabilities();
commit;
