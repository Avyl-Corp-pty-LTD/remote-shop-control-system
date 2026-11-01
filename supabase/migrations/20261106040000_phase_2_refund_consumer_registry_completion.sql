begin;

do $migration_preflight$
declare migration_count integer; latest_version text;
begin
  select count(*),max(version)
    into migration_count,latest_version
  from supabase_migrations.schema_migrations;

  if migration_count<>166 or latest_version<>'20261106030000'
     or (select count(*) from supabase_migrations.schema_migrations
       where version in ('20261106015000','20261106020000','20261106030000'))<>3 then
    raise exception 'refund_consumer_registry_completion_requires_sprint3a_166_migration_predecessor'
      using errcode='P0001';
  end if;

  if to_regprocedure('private.refund_catalog_consumer_discovery()') is null
     or to_regprocedure('private.assert_refund_consumer_registry()') is null
     or to_regprocedure('private.profitability_period_facts(uuid,text,date)') is null
     or to_regprocedure('public.owner_report_profitability_v1(uuid,text,date)') is null then
    raise exception 'refund_consumer_registry_completion_required_functions_missing'
      using errcode='P0001';
  end if;

  if (select count(*) from private.refund_catalog_consumer_discovery()
      where consumer_signature in (
        'private.profitability_period_facts(uuid,text,date)',
        'public.owner_report_profitability_v1(uuid,text,date)'))<>2 then
    raise exception 'profitability_refund_consumer_discovery_contract_mismatch'
      using errcode='P0001';
  end if;

  if exists(select 1 from private.refund_consumer_registry
      where consumer_signature in (
        'private.profitability_period_facts(uuid,text,date)',
        'public.owner_report_profitability_v1(uuid,text,date)')
        and classification<>'financial_reader') then
    raise exception 'profitability_refund_consumer_classification_conflict'
      using errcode='P0001';
  end if;

  if not exists(select 1 from pg_catalog.pg_proc p
      where p.oid='public.owner_report_profitability_v1(uuid,text,date)'::regprocedure
        and p.prosecdef and p.provolatile='s'
        and p.proconfig @> array['search_path=""']
        and has_function_privilege('authenticated',p.oid,'EXECUTE')
        and not has_function_privilege('anon',p.oid,'EXECUTE')
        and not has_function_privilege('service_role',p.oid,'EXECUTE')
        and position('private.require_owner_dashboard(p_shop_id)' in p.prosrc)>0)
     or not exists(select 1 from pg_catalog.pg_proc p
      where p.oid='private.profitability_period_facts(uuid,text,date)'::regprocedure
        and p.prosecdef and p.provolatile='s'
        and p.proconfig @> array['search_path=""']
        and not has_function_privilege('authenticated',p.oid,'EXECUTE')
        and not has_function_privilege('anon',p.oid,'EXECUTE')
        and not has_function_privilege('service_role',p.oid,'EXECUTE')) then
    raise exception 'profitability_refund_consumer_authorization_contract_mismatch'
      using errcode='P0001';
  end if;
end
$migration_preflight$;

-- Both functions participate in refund-aware financial reporting. The public
-- entry point is Owner-authorized; its private fact helper is not API-callable.
insert into private.refund_consumer_registry(consumer_signature,classification)
values
  ('private.profitability_period_facts(uuid,text,date)','financial_reader'),
  ('public.owner_report_profitability_v1(uuid,text,date)','financial_reader')
on conflict(consumer_signature) do nothing;

do $migration_postconditions$
begin
  if (select count(*) from private.refund_consumer_registry
      where consumer_signature in (
        'private.profitability_period_facts(uuid,text,date)',
        'public.owner_report_profitability_v1(uuid,text,date)')
        and classification='financial_reader')<>2 then
    raise exception 'profitability_refund_consumer_registry_postcondition_failed'
      using errcode='P0001';
  end if;

  perform private.assert_refund_consumer_registry();
  perform private.assert_sprint13_2b_capabilities();
end
$migration_postconditions$;

commit;
