begin;

do $credit_report_fail_visible_integrity$
declare
  source text;
  anchor text;
  replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.owner_report_credit_v1(uuid,text,date)'::regprocedure);
  anchor:=$old$
  if p.period_status='IN_PROGRESS' and closing<>(select coalesce(sum(l.remaining_cents),0)
      from private.checked_credit_obligation_ledger(p_shop_id,null::uuid) l) then r4:='MISMATCH'; end if;
$old$;
  replacement:=$new$
  if p.period_status='IN_PROGRESS' then
    begin
      if closing<>(select coalesce(sum(l.remaining_cents),0)
          from private.checked_credit_obligation_ledger(p_shop_id,null::uuid) l) then r4:='MISMATCH'; end if;
    exception when others then
      r4:='MISMATCH';
    end;
  end if;
$new$;
  if pg_catalog.strpos(source,anchor)>0 then
    execute pg_catalog.replace(source,anchor,replacement);
  elsif pg_catalog.strpos(source,'exception when others then'||chr(10)||'      r4:=''MISMATCH'';')=0 then
    raise exception 'sprint13_5_credit_integrity_anchor_missing' using errcode='P0001';
  end if;
end
$credit_report_fail_visible_integrity$;

commit;
