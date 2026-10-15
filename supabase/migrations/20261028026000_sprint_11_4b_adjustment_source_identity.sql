begin;

create or replace function private.assert_count_adjustment_link(target_shop uuid, target_line uuid)
returns void language plpgsql security definer set search_path = '' as $function$
declare
  line_row public.stock_reconciliation_decision_lines;
  source_operation uuid;
  source_session uuid;
  movement_count bigint;
begin
  select d.* into line_row from public.stock_reconciliation_decision_lines d
    where d.shop_id=target_shop and d.id=target_line;
  if not found then return; end if;
  select h.operation_id,c.shop_session_id into source_operation,source_session
    from public.stock_reconciliation_decisions h
    join public.stock_counts c on c.shop_id=h.shop_id and c.id=h.count_id
   where h.shop_id=line_row.shop_id and h.id=line_row.decision_id;
  select count(*) into movement_count from public.inventory_movements m
    where m.shop_id=target_shop and m.reconciliation_line_id=target_line;
  if line_row.decision='approve' and movement_count<>1 then
    raise exception 'approved_count_adjustment_missing' using errcode='23514';
  end if;
  if line_row.decision='reject' and movement_count<>0 then
    raise exception 'rejected_count_adjustment_present' using errcode='23514';
  end if;
  if movement_count=1 and not exists(
    select 1 from public.inventory_movements m
     where m.shop_id=target_shop and m.reconciliation_line_id=target_line
       and m.operation_id=source_operation and m.shop_session_id=source_session
  ) then
    raise exception 'count_adjustment_source_mismatch' using errcode='23514';
  end if;
end;
$function$;

commit;
