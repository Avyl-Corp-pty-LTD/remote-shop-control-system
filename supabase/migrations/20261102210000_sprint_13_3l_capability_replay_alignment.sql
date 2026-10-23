begin;

-- Some already-migrated local RCSS installations applied 13.3g before its
-- final review edits were incorporated into that migration source. Align the
-- capability assertion additively, without changing canonical business rows.
-- Clean replays already contain both reviewed checks, so this is a no-op
-- there. Each rewrite has a unique static anchor and is deterministic.
do $capability_alignment$
declare source text; needle text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_3_capabilities()'::regprocedure);

  if pg_catalog.strpos(source,'Sprint 13.3 assertion is not chained into activation')=0 then
    needle:=$needle$  if not rcss_resolution.resolution_boundary_intact() then bad:=array_append(bad,'C1-C7 effective privilege graph'); end if;$needle$;
    replacement:=needle||E'\n'||$block$  if to_regprocedure('private.assert_closing_regime_capabilities()') is null
     or pg_catalog.strpos(pg_catalog.pg_get_functiondef(
       'private.assert_closing_regime_capabilities()'::regprocedure),
       'private.assert_sprint13_3_capabilities')=0 then
    bad:=array_append(bad,'Sprint 13.3 assertion is not chained into activation');
  end if;$block$;
    if pg_catalog.strpos(source,needle)=0
       or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,needle,''))<>pg_catalog.length(needle) then
      raise exception 'sprint_13_3_activation_chain_alignment_anchor_mismatch' using errcode='P0001';
    end if;
    source:=pg_catalog.replace(source,needle,replacement);
  end if;

  if pg_catalog.strpos(source,'C2 unexpected column-level writer grant')=0 then
    needle:=$needle$  if exists(select 1 from pg_roles r cross join pg_class c join pg_namespace n on n.oid=c.relnamespace$needle$;
    replacement:=$block$  -- pg_attribute.attacl contains explicit column grants only.
  if exists(select 1 from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
     where n.nspname='rcss_resolution'
       and c.relname in ('resolution_records','resolution_dispositions','resolution_links',
         'local_recovery_claims','local_recovery_claim_payloads')
       and a.attacl is not null) then
    bad:=array_append(bad,'C2 unexpected column-level writer grant');
  end if;
  if exists(select 1 from pg_roles r cross join pg_class c join pg_namespace n on n.oid=c.relnamespace$block$;
    if pg_catalog.strpos(source,needle)=0
       or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,needle,''))<>pg_catalog.length(needle) then
      raise exception 'sprint_13_3_column_acl_alignment_anchor_mismatch' using errcode='P0001';
    end if;
    source:=pg_catalog.replace(source,needle,replacement);
  end if;

  execute source;
end
$capability_alignment$;

select private.assert_sprint13_3_capabilities();
commit;
