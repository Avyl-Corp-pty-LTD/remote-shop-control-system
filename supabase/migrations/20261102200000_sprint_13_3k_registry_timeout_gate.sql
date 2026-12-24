begin;

-- N-3: two Sprint 13.3 capability signatures are explicitly canonical
-- writers in the reviewed registry. Preserve existing rows and fail closed
-- on an incorrect classification instead of silently replacing it.
create or replace function private.assert_refund_consumer_registry()
returns void language plpgsql security definer set search_path=''
as $function$
begin
  if exists(select 1 from private.refund_catalog_consumer_discovery() d
      left join private.refund_consumer_registry r using(consumer_signature) where r.consumer_signature is null)
    or exists(select 1 from private.refund_consumer_registry r
      where (position('(' in r.consumer_signature)>0 and to_regprocedure(r.consumer_signature) is null)
        or (position('(' in r.consumer_signature)=0 and to_regclass(r.consumer_signature) is null)) then
    raise exception 'unclassified_refund_consumer' using errcode='P0001';
  end if;
  if exists(select 1 from private.refund_consumer_registry
      where consumer_signature in ('private.assert_closing_regime_capabilities_pre_sprint133()',
        'private.assert_sprint13_3_capabilities()', 'private.assert_refund_consumer_registry()',
        'private.assert_sprint13_3_1_finite_timeout_contract()')
        and classification is distinct from 'canonical_writer')
    or (select count(*) from private.refund_consumer_registry
      where consumer_signature in ('private.assert_closing_regime_capabilities_pre_sprint133()',
        'private.assert_sprint13_3_capabilities()', 'private.assert_refund_consumer_registry()',
        'private.assert_sprint13_3_1_finite_timeout_contract()'))<>4 then
    raise exception 'refund_consumer_classification_mismatch' using errcode='P0001';
  end if;
end
$function$;
revoke all on function private.assert_refund_consumer_registry() from public,anon,authenticated,service_role;

-- N-4: the Owner/Worker API transaction has bounded server-side execution for
-- every PostgREST login role. This is an activation prerequisite; it does not
-- ALTER ROLE or change hosted configuration.
create function private.assert_sprint13_3_1_finite_timeout_contract()
returns void language plpgsql security definer set search_path=''
as $function$
declare bad text[]:=array[]::text[]; requirement record; configured text;
begin
  for requirement in select * from (values
      ('authenticator','statement_timeout'),('authenticator','lock_timeout'),
      ('authenticated','statement_timeout'),('service_role','statement_timeout')) as v(role_name,setting_name)
  loop
    select (select split_part(s.cfg,'=',2) from (
        select unnest(r.rolconfig) cfg, 1 precedence from pg_catalog.pg_roles r where r.rolname=requirement.role_name
        union all
        select unnest(drs.setconfig) cfg,
          case when drs.setrole<>0 and drs.setdatabase<>0 then 4
            when drs.setrole<>0 then 3 when drs.setdatabase<>0 then 2 else 1 end precedence
        from pg_catalog.pg_db_role_setting drs
        where drs.setrole in (0,(select oid from pg_catalog.pg_roles where rolname=requirement.role_name))
          and drs.setdatabase in (0,(select oid from pg_catalog.pg_database where datname=current_database()))
      ) s where split_part(s.cfg,'=',1)=requirement.setting_name order by s.precedence desc limit 1)
      into configured;
    if configured is null then
      bad:=array_append(bad,requirement.role_name||'.'||requirement.setting_name||'=missing');
    else
      begin
        if configured::interval<=interval '0' or configured::interval>interval '8 seconds' then
          bad:=array_append(bad,requirement.role_name||'.'||requirement.setting_name||'=unbounded_or_over_8s');
        end if;
      exception when others then
        bad:=array_append(bad,requirement.role_name||'.'||requirement.setting_name||'=invalid');
      end;
    end if;
  end loop;
  if cardinality(bad)>0 then
    raise exception 'sprint13_3_finite_timeout_contract_incomplete' using errcode='P0001',detail=array_to_string(bad,',');
  end if;
end
$function$;
revoke all on function private.assert_sprint13_3_1_finite_timeout_contract() from public,anon,authenticated,service_role;

insert into private.refund_consumer_registry(consumer_signature,classification) values
  ('private.assert_sprint13_3_1_finite_timeout_contract()','canonical_writer'),
  ('private.assert_refund_consumer_registry()','canonical_writer')
on conflict(consumer_signature) do nothing;

-- Chain the exact registry contract into the already cumulative capability
-- assertion. The body rewrite is static, unique-anchor checked and replayable.
do $registry_assertion_chain$
declare source text; needle text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_3_capabilities()'::regprocedure);
  -- Target the stable function-body head shared by a clean migration replay
  -- and a local installation whose 13.3g source was edited after apply. Do
  -- not depend on which fail-closed capability predicate is first.
  needle:=E'begin\n  if ';
  replacement:=E'begin\n  if (select count(*) from private.refund_consumer_registry where consumer_signature in (''private.assert_closing_regime_capabilities_pre_sprint133()'',''private.assert_sprint13_3_capabilities()'') and classification=''canonical_writer'')<>2 then bad:=array_append(bad,''refund writer registry classification''); end if;\n  if ';
  if pg_catalog.strpos(source,needle)=0
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,needle,''))<>pg_catalog.length(needle) then
    raise exception 'sprint_13_3_registry_chain_anchor_mismatch' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;
end
$registry_assertion_chain$;

do $timeout_assertion_chain$
declare source text; needle text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_closing_regime_capabilities()'::regprocedure);
  needle:='  perform private.assert_sprint13_3_capabilities();';
  replacement:=needle||E'\n  perform private.assert_sprint13_3_1_finite_timeout_contract();';
  if pg_catalog.strpos(source,needle)=0
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,needle,''))<>pg_catalog.length(needle) then
    raise exception 'sprint_13_3_timeout_chain_anchor_mismatch' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;
end
$timeout_assertion_chain$;

-- L-04: an accepted operation match establishes claim linkage, but the
-- explicit §3.4 ban on verifying unknown/integrity exposures remains absolute.
-- Canonical residue is likewise an unresolved alarm. Pin exact source anchors.
do $claim_exposure_safety$
declare source text; needle text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('rcss_resolution.resolution_snapshot(uuid,text,uuid)'::regprocedure);
  needle:=$needle$      elsif canonical.operation_id is not null and canonical.state='accepted' then
        claim_code:='claim_matches_accepted_operation'; proof_op:=canonical.operation_id;$needle$;
  replacement:=$replacement$      elsif canonical.operation_id is not null and canonical.state='accepted'
          and rcss_resolution.resolution_residue_present(p_shop,canonical.operation_id) then
        claim_code:='canonical_residue_present'; proof_op:=canonical.operation_id;
      elsif canonical.operation_id is not null and canonical.state='accepted' then
        claim_code:='claim_matches_accepted_operation'; proof_op:=canonical.operation_id;$replacement$;
  if pg_catalog.strpos(source,needle)=0
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,needle,''))<>pg_catalog.length(needle) then
    raise exception 'sprint_13_3_claim_match_anchor_mismatch' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,needle,replacement);
  needle:=$needle$'derivationStatus',e.derivation_status,'tier',case when claim_code='claim_matches_accepted_operation' then 'verified' else 'unresolved' end,
        'code',claim_code,'classificationCode',claim_code,$needle$;
  replacement:=$replacement$'derivationStatus',e.derivation_status,'tier',case
          when claim_code='claim_matches_accepted_operation' and e.domain not in ('unknown','integrity') then 'verified'
          else 'unresolved' end,
        'code',case when claim_code='claim_matches_accepted_operation' and e.domain in ('unknown','integrity')
          then case e.domain when 'integrity' then 'canonical_residue_present' else 'exposure_unknown' end
          else claim_code end,
        'classificationCode',case when claim_code='claim_matches_accepted_operation' and e.domain in ('unknown','integrity')
          then case e.domain when 'integrity' then 'canonical_residue_present' else 'exposure_unknown' end
          else claim_code end,$replacement$;
  if pg_catalog.strpos(source,needle)=0
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,needle,''))<>pg_catalog.length(needle) then
    raise exception 'sprint_13_3_claim_exposure_anchor_mismatch' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,needle,replacement);
  execute source;
end
$claim_exposure_safety$;

alter table rcss_resolution.resolution_dispositions
  drop constraint resolution_dispositions_check1,
  add constraint resolution_dispositions_check1 check (
    (tier='verified') = (
      code in ('no_external_effect_by_type','represented_by_count_adjustment')
      or (code='claim_matches_accepted_operation' and domain not in ('unknown','integrity'))
    ));
alter table rcss_resolution.resolution_dispositions
  drop constraint resolution_dispositions_check7,
  add constraint resolution_dispositions_check7 check (
    ((code in ('claim_matches_accepted_operation','claim_tracked_by_operation','canonical_operation_not_terminal',
      'operation_id_held_by_different_operation','device_sequence_held_by_different_operation'))
      = (proof_operation_id is not null)) or code='canonical_residue_present');

-- Re-pin R7 for the single reviewed resolution_snapshot clarification above.
-- The reachable set and all privilege/member predicates remain unchanged.
create or replace function rcss_resolution.resolution_boundary_manifest()
returns text language sql immutable security definer set search_path=''
as $function$
  -- Re-pinned from the exact 69-function graph after the hosted pg_net
  -- compatibility amendments in migrations 13.3g–13.3j.
  select 'd242b8e2c4061bca6ebd4bb4fe2d24029636858b055ee8a9ad0f77a1225a0e02'
$function$;
revoke all on function rcss_resolution.resolution_boundary_manifest() from public,anon,authenticated,service_role;

select private.assert_refund_consumer_registry();
select private.assert_sprint13_3_capabilities();
commit;
