begin;

-- Reconcile the credit report reader across installation paths. A reader built
-- incrementally during Sprint 13.5 carries a final ledger-validity check that a
-- from-zero replay of the earlier correction migrations does not produce. The
-- check is the accepted behaviour (an invalid obligation ledger is an R4
-- MISMATCH in every period state), so install it when absent and leave an
-- already-correct reader untouched. Metric formulas are unchanged.
do $credit_report_ledger_validity_reconciliation$
declare
  source text;
  anchor_at integer;
  anchor text := $anchor$  return jsonb_build_object('definitionVersion',1,'report','credit'$anchor$;
  check_line text := $check$  if exists(select 1 from private.credit_obligation_ledger(p_shop_id,null::uuid) l where l.ledger_valid is distinct from true) then r4:='MISMATCH'; end if;$check$;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_credit_v1(uuid,text,date)'::regprocedure);
  if pg_catalog.strpos(source,'ledger_valid is distinct from true')>0 then
    return;
  end if;
  if pg_catalog.strpos(source,anchor)=0 then
    raise exception 'sprint13_5_credit_report_ledger_validity_anchor_missing' using errcode='P0001';
  end if;
  -- The reader has an empty-period return and a normal return; the check belongs
  -- only before the last (normal) return, as in the incrementally built reader.
  anchor_at:=pg_catalog.length(source)-pg_catalog.strpos(pg_catalog.reverse(source),pg_catalog.reverse(anchor))
    -pg_catalog.length(anchor)+2;
  execute pg_catalog.left(source,anchor_at-1)||chr(10)||check_line||chr(10)||pg_catalog.substr(source,anchor_at);
end
$credit_report_ledger_validity_reconciliation$;

commit;
