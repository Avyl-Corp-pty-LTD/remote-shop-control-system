begin;
do $credit_r4_conservation_check$
declare source text; anchor text; addition text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_credit_v1(uuid,text,date)'::regprocedure);
  anchor:='  if exists(select 1 from private.credit_obligation_ledger(p_shop_id,null::uuid) l where l.ledger_valid is distinct from true) then r4:=''MISMATCH''; end if;';
  addition:=$sql$
  if closing-opening<>issued-allocated-reductions then r4:='MISMATCH'; end if;
  if exists(select 1 from public.credit_obligations o
      where o.shop_id=p_shop_id and o.recorded_at<end_at
        and (coalesce((select sum(a.amount_cents::numeric) from public.credit_repayment_allocations a
          where a.shop_id=o.shop_id and a.obligation_id=o.id and a.recorded_at<end_at),0)
          +coalesce((select sum(x.amount_cents::numeric) from private.credit_obligation_reductions x
          where x.shop_id=o.shop_id and x.obligation_id=o.id and x.recorded_at<end_at),0))>o.original_cents::numeric) then r4:='MISMATCH'; end if;
  if p.period_status='IN_PROGRESS' and closing<>(select coalesce(sum(l.remaining_cents),0)
      from private.checked_credit_obligation_ledger(p_shop_id,null::uuid) l) then r4:='MISMATCH'; end if;
$sql$;
  if pg_catalog.strpos(source,anchor)>0 then
    execute pg_catalog.replace(source,anchor,addition||chr(10)||anchor);
  elsif pg_catalog.strpos(source,'closing-opening<>issued-allocated-reductions')=0 then
    raise exception 'sprint13_5_credit_r4_conservation_anchor_missing' using errcode='P0001';
  end if;
end
$credit_r4_conservation_check$;
commit;
