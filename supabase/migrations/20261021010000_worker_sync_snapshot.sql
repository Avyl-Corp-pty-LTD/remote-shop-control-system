begin;

create function public.worker_sync_snapshot(
  p_shop_id uuid,
  p_relevant_session_ids uuid[] default '{}',
  p_relevant_operation_ids uuid[] default '{}',
  p_relevant_product_ids uuid[] default '{}'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare snapshot jsonb;
begin
  if p_shop_id is null
     or (select auth.uid()) is null
     or not exists (
       select 1 from public.shop_memberships m
       where m.shop_id=p_shop_id and m.user_id=(select auth.uid())
         and m.revoked_at is null and m.role in ('owner'::public.shop_role,'worker'::public.shop_role)
     ) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  if coalesce(cardinality(p_relevant_session_ids),0)>256
     or coalesce(cardinality(p_relevant_operation_ids),0)>4096
     or coalesce(cardinality(p_relevant_product_ids),0)>512 then
    raise exception 'worker_snapshot_scope_too_large' using errcode='22023';
  end if;
  if (select count(*) from public.shop_catalogue_current c where c.shop_id=p_shop_id and c.is_active)>2048
     or (select count(*) from public.inventory_balance_view b where b.shop_id=p_shop_id)>10000
     -- Up to 256 requested historical sessions plus the single active session.
     or (select count(*) from public.shop_sessions s where s.shop_id=p_shop_id and (s.state='active' or s.id=any(coalesce(p_relevant_session_ids,'{}'::uuid[]))))>257
     or (select count(distinct m.operation_id) from public.inventory_movement_view m where m.shop_id=p_shop_id and m.operation_id=any(coalesce(p_relevant_operation_ids,'{}'::uuid[])))>4096
     or (select count(distinct m.operation_id) from public.cash_movement_view m where m.shop_id=p_shop_id and m.operation_id=any(coalesce(p_relevant_operation_ids,'{}'::uuid[])))>4096 then
    raise exception 'worker_snapshot_response_too_large' using errcode='22023';
  end if;

  -- A STABLE function observes one statement snapshot across all component reads.
  select jsonb_build_object(
    'shop_id',p_shop_id,
    'catalogue',coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id',c.product_id,'shop_id',c.shop_id,'name',c.name,'kind',c.kind,
        'unit_code',c.unit_code,'unit_max_decimals',c.unit_max_decimals,
        'pricing_mode',c.pricing_mode,'is_active',c.is_active,'price_id',c.price_id,
        'price_cents',c.price_cents,'price_effective_from',c.price_effective_from,
        'updated_at',c.updated_at
      ) order by c.product_id)
      from public.shop_catalogue_current c where c.shop_id=p_shop_id and c.is_active
    ),'[]'::jsonb),
    'projection_product_references',coalesce((
      select jsonb_agg(jsonb_build_object('product_id',p.id,'shop_id',p.shop_id,'product_kind',p.kind) order by p.id)
      from public.products p where p.shop_id=p_shop_id and p.id=any(coalesce(p_relevant_product_ids,'{}'::uuid[]))
    ),'[]'::jsonb),
    'sessions',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',s.id,'shop_id',s.shop_id,'state',s.state,'business_date',s.business_date,
        'opened_at',s.opened_at,'created_at',s.created_at
      ) order by s.id)
      from public.shop_sessions s
      where s.shop_id=p_shop_id and (s.state='active' or s.id=any(coalesce(p_relevant_session_ids,'{}'::uuid[])))
    ),'[]'::jsonb),
    'inventory',jsonb_build_object(
      'balances',coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_id',b.product_id,'shop_id',b.shop_id,
          'expected_quantity_thousandths',b.expected_quantity_thousandths,
          'is_active',b.is_active,'is_sellable',b.is_sellable,'unit_code',b.unit_code
        ) order by b.product_id)
        from public.inventory_balance_view b where b.shop_id=p_shop_id
      ),'[]'::jsonb),
      'movements',coalesce((
        select jsonb_agg(jsonb_build_object('shop_id',m.shop_id,'operation_id',m.operation_id) order by m.operation_id)
        from (select distinct shop_id,operation_id from public.inventory_movement_view where shop_id=p_shop_id and operation_id=any(coalesce(p_relevant_operation_ids,'{}'::uuid[]))) m
      ),'[]'::jsonb)
    ),
    'cash',jsonb_build_object(
      'position',(select jsonb_build_object(
        'shop_id',p.shop_id,'shop_session_id',p.shop_session_id,'state',p.state,
        'expected_cash_cents',p.expected_cash_cents,'basis_cents',p.basis_cents,
        'movement_net_cents',p.movement_net_cents
      ) from public.cash_position_view p where p.shop_id=p_shop_id and p.state='active'),
      'movements',coalesce((
        select jsonb_agg(jsonb_build_object('shop_id',m.shop_id,'operation_id',m.operation_id) order by m.operation_id)
        from (select distinct shop_id,operation_id from public.cash_movement_view where shop_id=p_shop_id and operation_id=any(coalesce(p_relevant_operation_ids,'{}'::uuid[]))) m
      ),'[]'::jsonb)
    )
  ) into snapshot;
  return snapshot;
end
$function$;

revoke all on function public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[]) from public,anon,service_role;
grant execute on function public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[]) to authenticated;

commit;
