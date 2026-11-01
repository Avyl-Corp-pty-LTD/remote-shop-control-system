begin;

do $cash_quality_precedence$
declare
  source text;
  old_block text;
  new_block text;
  old_declare text;
  new_declare text;
  owner_before oid;
  security_before boolean;
  config_before text[];
  acl_before aclitem[];
  owner_after oid;
  security_after boolean;
  config_after text[];
  acl_after aclitem[];
begin
  select p.proowner,p.prosecdef,p.proconfig,p.proacl
    into owner_before,security_before,config_before,acl_before
  from pg_catalog.pg_proc p
  where p.oid='public.owner_report_cash_v2(uuid,text,date)'::regprocedure;
  if not found or not security_before or not (config_before @> array['search_path=""','statement_timeout=10s']::text[]) then
    raise exception 'sprint_3b_cash_quality_precondition_failed' using errcode='P0001';
  end if;

  source:=pg_catalog.pg_get_functiondef('public.owner_report_cash_v2(uuid,text,date)'::regprocedure);
  old_declare:=$old$unreviewed_count integer:=0; pending_count integer:=0; attention_count integer:=0; unsynced boolean:=false; quality text;$old$;
  new_declare:=$new$unreviewed_count integer:=0; pending_count integer:=0; attention_count integer:=0; unsynced boolean:=false;
  unknown_basis boolean:=false; quality text;$new$;
  old_block:=$old$quality:=case when result->>'status'='NO_SESSIONS_IN_PERIOD' then 'UNKNOWN'
    when coalesce(result->'reconciliation'->>'R2','UNKNOWN')='MISMATCH' or exception_count>0 or unreviewed_count>0 or attention_count>0 then 'NEEDS_ATTENTION'
    when missing_count>0 or pending_count>0 or unsynced then 'INCOMPLETE'
    else coalesce(result->>'quality','UNKNOWN') end;$old$;
  new_block:=$new$select coalesce(bool_or(b.basis_cents is null),false) into unknown_basis
  from public.shop_sessions s
  cross join lateral private.cash_session_basis(s.shop_id,s.id) b
  where s.shop_id=p_shop_id and s.id=any(chosen_ids);

  quality:=case when unknown_basis or result->>'status'='NO_SESSIONS_IN_PERIOD' then 'UNKNOWN'
    when coalesce(result->'reconciliation'->>'R2','UNKNOWN')='MISMATCH' or exception_count>0 or unreviewed_count>0 or attention_count>0 then 'NEEDS_ATTENTION'
    when result->'period'->>'status' is distinct from 'CLOSED'
      or missing_count>0 or pending_count>0 or unsynced then 'INCOMPLETE'
    else 'GOOD' end;$new$;
  if pg_catalog.strpos(source,old_declare)=0
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_declare,''))<>pg_catalog.length(old_declare) then
    raise exception 'sprint_3b_cash_quality_declare_anchor_missing_or_ambiguous' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,old_declare,new_declare);
  if pg_catalog.strpos(source,old_block)=0
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_block,''))<>pg_catalog.length(old_block) then
    raise exception 'sprint_3b_cash_quality_anchor_missing_or_ambiguous' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,old_block,new_block);
  if pg_catalog.strpos(source,'select coalesce(bool_or(b.basis_cents is null),false) into unknown_basis')=0 then
    raise exception 'sprint_3b_cash_quality_basis_guard_missing' using errcode='P0001';
  end if;
  execute source;

  select p.proowner,p.prosecdef,p.proconfig,p.proacl
    into owner_after,security_after,config_after,acl_after
  from pg_catalog.pg_proc p
  where p.oid='public.owner_report_cash_v2(uuid,text,date)'::regprocedure;
  if owner_after is distinct from owner_before or security_after is distinct from security_before
     or config_after is distinct from config_before or acl_after is distinct from acl_before
     or pg_catalog.strpos(pg_catalog.pg_get_functiondef('public.owner_report_cash_v2(uuid,text,date)'::regprocedure),
       'unknown_basis or result->>''status''=''NO_SESSIONS_IN_PERIOD''')=0
     or pg_catalog.strpos(pg_catalog.pg_get_functiondef('public.owner_report_cash_v2(uuid,text,date)'::regprocedure),
       'is distinct from ''CLOSED''')=0 then
    raise exception 'sprint_3b_cash_quality_postcondition_failed' using errcode='P0001';
  end if;
end
$cash_quality_precedence$;

commit;
