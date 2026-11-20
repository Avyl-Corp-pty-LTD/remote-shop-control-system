begin;

-- Corrections to private.fp_covered_sales_v1 found while proving it on a disposable database:
--  1. Financial Performance v1 reports uncovered-event periods as COGS availability 'UNKNOWN' (no day produced a
--     figure) or 'PARTIAL' (some days did), not the profitability reader's 'PARTIAL_COST_COVERAGE'. R-P9(b) now uses
--     the vocabulary that reader really emits.
--  2. The covered block carries the sales-data status v1 reports for the period (`salesDataStatus`), so a client can
--     caveat a period whose sales data is still in progress. v1 withholds overall gross profit in that case; the
--     covered measure keeps its approved contract (integrity-gated) and discloses the status instead.
-- Anchors are exactly-once and fail closed; a re-run is a no-op. The helper is not digest-pinned (only the public
-- reader is), so no assertion needs re-pinning.
do $covered_review_fixes$
declare src text; old_text text; n integer;
begin
  src:=pg_catalog.pg_get_functiondef('private.fp_covered_sales_v1(uuid,date,date,jsonb)'::regprocedure);
  if position($a$overall_avail in ('UNKNOWN','PARTIAL')$a$ in src)=0 then
    old_text:=$a$overall_avail='PARTIAL_COST_COVERAGE'$a$;
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'covered_review_anchor_missing_or_ambiguous: availability (found %)',n using errcode='P0001'; end if;
    src:=replace(src,old_text,$a$overall_avail in ('UNKNOWN','PARTIAL')$a$);
  end if;
  if position('salesDataStatus' in src)=0 then
    old_text:=$a$  select a.activated_at into activated_at from private.inventory_costing_activations a where a.shop_id=p_shop_id;$a$;
    n:=(length(src)-length(replace(src,old_text,'')))/length(old_text);
    if n<>1 then raise exception 'covered_review_anchor_missing_or_ambiguous: status (found %)',n using errcode='P0001'; end if;
    src:=replace(src,old_text,old_text||$a$
  base:=base||jsonb_build_object('salesDataStatus',p_v1->'completeness'->>'physicalSales');$a$);
  end if;
  execute src;
end
$covered_review_fixes$;

select private.assert_refund_consumer_registry();
select private.assert_sprint13_2a_capabilities();

commit;
