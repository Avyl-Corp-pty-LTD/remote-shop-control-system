begin;

create function public.list_stock_reconciliation(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid := (select auth.uid()); role_name public.shop_role; result jsonb;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.role into role_name from public.shop_memberships m
    where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  if not found or role_name<>'owner' then raise exception 'not_authorized' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'countId',c.id,'sessionId',c.shop_session_id,'closingAttemptSeq',c.closing_attempt_seq,
    'countOrdinal',c.shop_count_ordinal,'recordedAt',c.recorded_at,
    'lines',coalesce((select jsonb_agg(jsonb_build_object(
      'productId',l.product_id,'productName',p.name,'unitCode',l.unit_code,'unitMaxDecimals',u.max_decimals,
      'expectedThousandths',(l.expected_quantity*1000)::bigint::text,
      'countedThousandths',(l.counted_quantity*1000)::bigint::text,
      'differenceThousandths',(l.difference*1000)::bigint::text,
      'state',case
        when l.difference=0 then 'zero_difference'
        when exists(select 1 from public.stock_reconciliation_decision_lines d where d.shop_id=l.shop_id and d.count_id=l.count_id and d.product_id=l.product_id and d.decision='approve') then 'adjusted'
        when exists(select 1 from public.stock_reconciliation_decision_lines d where d.shop_id=l.shop_id and d.count_id=l.count_id and d.product_id=l.product_id and d.decision='reject') then 'not_adjusted'
        when exists(select 1 from public.stock_count_line_unresolved_ops u where u.shop_id=l.shop_id and u.count_id=l.count_id and u.count_line_product_id=l.product_id)
          or exists(select 1 from public.stock_unresolved_physical_op_association_view v where v.shop_id=l.shop_id and v.count_id=l.count_id and v.product_id=l.product_id and not v.represented_by_count_adjustment) then 'pending_investigation'
        when exists(select 1 from public.stock_counts n join public.stock_count_lines nl on nl.shop_id=n.shop_id and nl.count_id=n.id and nl.product_id=l.product_id where n.shop_id=l.shop_id and n.validity='valid' and n.shop_count_ordinal>c.shop_count_ordinal)
          or exists(select 1 from public.stock_counts n join public.stock_count_scope_exclusions x on x.shop_id=n.shop_id and x.count_id=n.id and x.product_id=l.product_id and x.exclusion_reason='inactive_zero_expected' where n.shop_id=l.shop_id and n.validity='valid' and n.shop_count_ordinal>c.shop_count_ordinal) then 'superseded'
        else 'pending' end,
      'decisionReason',(select d.reason_code from public.stock_reconciliation_decision_lines d where d.shop_id=l.shop_id and d.count_id=l.count_id and d.product_id=l.product_id limit 1)
    ) order by p.name,l.product_id) from public.stock_count_lines l join public.products p on p.id=l.product_id and p.shop_id=l.shop_id join public.units u on u.code=l.unit_code where l.shop_id=c.shop_id and l.count_id=c.id),'[]'::jsonb)
  ) order by c.shop_count_ordinal desc)) into result
  from public.stock_counts c where c.shop_id=p_shop_id and c.validity='valid';
  return coalesce(result,'[]'::jsonb);
end;
$function$;

create function public.get_stock_reconciliation_status(p_shop_id uuid,p_operation_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid := (select auth.uid()); actor_role public.shop_role; op public.operations;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.role into actor_role from public.shop_memberships m
    where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  if not found or actor_role<>'owner' then raise exception 'not_authorized' using errcode='42501'; end if;
  select o.* into op from public.operations o where o.shop_id=p_shop_id and o.operation_id=p_operation_id
    and o.actor_user_id=actor and o.operation_type='stock.reconciliation_decide';
  if not found then return jsonb_build_object('state','unknown'); end if;
  if op.state in ('claimed','awaiting_dependencies','reserved') then return jsonb_build_object('state','pending'); end if;
  return jsonb_build_object('state',op.state,'code',op.result_code);
end;
$function$;
revoke all on function public.list_stock_reconciliation(uuid) from public,anon,authenticated,service_role;
grant execute on function public.list_stock_reconciliation(uuid) to authenticated;
revoke all on function public.get_stock_reconciliation_status(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_stock_reconciliation_status(uuid,uuid) to authenticated;

commit;
