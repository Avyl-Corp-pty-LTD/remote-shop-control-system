begin;

-- Fail clearly rather than rewriting any existing reconciliation history.
do $preflight$
begin
  if exists (
    select 1
    from public.stock_reconciliation_decisions d
    join public.stock_reconciliation_decision_lines l
      on l.shop_id=d.shop_id and l.decision_id=d.id
    where l.count_id is distinct from d.count_id
  ) then
    raise exception 'stock_reconciliation_decision_count_identity_conflict'
      using errcode='23514';
  end if;
end;
$preflight$;

-- The composite parent key lets the line's existing decision and count columns
-- be enforced as one relationship. Replace the weaker header FK rather than
-- keeping two constraints for the same reference.
alter table public.stock_reconciliation_decisions
  add constraint stock_reconciliation_decisions_identity_key
  unique (shop_id, id, count_id);

alter table public.stock_reconciliation_decision_lines
  drop constraint stock_reconciliation_decision_lines_shop_id_decision_id_fkey;

alter table public.stock_reconciliation_decision_lines
  add constraint stock_reconciliation_decision_lines_decision_count_fkey
  foreign key (shop_id, decision_id, count_id)
  references public.stock_reconciliation_decisions(shop_id, id, count_id)
  on delete restrict;

commit;
