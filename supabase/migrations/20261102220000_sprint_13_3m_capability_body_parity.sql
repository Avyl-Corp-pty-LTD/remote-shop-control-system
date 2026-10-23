begin;

-- Normalize two harmless formatting differences created when migration 13.3l
-- repairs an installation whose 13.3g function predates its final review
-- edits. The predicates and result are unchanged; the canonical ordering and
-- comment now match a clean replay exactly. Clean replays are a no-op.
do $capability_body_parity$
declare source text; old_block text; new_block text; old_comment text; new_comment text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_3_capabilities()'::regprocedure);
  old_block:=$old$  if not rcss_resolution.resolution_boundary_intact() then bad:=array_append(bad,'C1-C7 effective privilege graph'); end if;
  if to_regprocedure('private.assert_closing_regime_capabilities()') is null
     or pg_catalog.strpos(pg_catalog.pg_get_functiondef(
       'private.assert_closing_regime_capabilities()'::regprocedure),
       'private.assert_sprint13_3_capabilities')=0 then
    bad:=array_append(bad,'Sprint 13.3 assertion is not chained into activation');
  end if;$old$;
  new_block:=$new$  if to_regprocedure('private.assert_closing_regime_capabilities()') is null
     or pg_catalog.strpos(pg_catalog.pg_get_functiondef(
       'private.assert_closing_regime_capabilities()'::regprocedure),
       'private.assert_sprint13_3_capabilities')=0 then
    bad:=array_append(bad,'Sprint 13.3 assertion is not chained into activation');
  end if;
  if not rcss_resolution.resolution_boundary_intact() then bad:=array_append(bad,'C1-C7 effective privilege graph'); end if;$new$;
  if pg_catalog.strpos(source,old_block)>0 then
    if pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_block,''))<>pg_catalog.length(old_block) then
      raise exception 'sprint_13_3_capability_body_order_ambiguous' using errcode='P0001';
    end if;
    source:=pg_catalog.replace(source,old_block,new_block);
  end if;

  old_comment:=$old$  -- pg_attribute.attacl contains explicit column grants only.$old$;
  new_comment:=$new$  -- attacl stores column grants only. Table-level INSERT on the five append
  -- tables remains the approved shape; any column grant, including SELECT,
  -- is an independently reviewable deviation and fails closed.$new$;
  if pg_catalog.strpos(source,old_comment)>0 then
    if pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_comment,''))<>pg_catalog.length(old_comment) then
      raise exception 'sprint_13_3_capability_comment_ambiguous' using errcode='P0001';
    end if;
    source:=pg_catalog.replace(source,old_comment,new_comment);
  end if;

  if pg_catalog.strpos(source,'Sprint 13.3 assertion is not chained into activation')=0
     or pg_catalog.strpos(source,'C2 unexpected column-level writer grant')=0 then
    raise exception 'sprint_13_3_capability_body_parity_missing' using errcode='P0001';
  end if;
  execute source;
end
$capability_body_parity$;

select private.assert_sprint13_3_capabilities();
commit;
