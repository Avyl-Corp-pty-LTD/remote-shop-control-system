begin;

-- Keep the original snapshot implementation private as the source for the new structural v3 contract.
alter function public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[]) set schema private;
alter function private.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[]) rename to worker_sync_snapshot_unmasked;
alter function private.worker_sync_snapshot_unmasked(uuid,uuid[],uuid[],uuid[]) owner to postgres;
revoke all on function private.worker_sync_snapshot_unmasked(uuid,uuid[],uuid[],uuid[]) from public,anon,authenticated,service_role;

alter function public.list_stock_products(uuid) set schema private;
alter function private.list_stock_products(uuid) rename to list_stock_products_unmasked;
alter function public.list_receiving_lines(uuid) set schema private;
alter function private.list_receiving_lines(uuid) rename to list_receiving_lines_unmasked;
revoke all on function private.list_stock_products_unmasked(uuid),private.list_receiving_lines_unmasked(uuid) from public,anon,authenticated,service_role;

create function private.stock_count_blind_window(target_shop uuid)
returns table(session_id uuid, closing_attempt_seq integer, visibility_generation bigint, context_id uuid)
language sql stable security definer set search_path = '' as $function$
  select s.id,h.seq,c.visibility_generation,cxt.context_id
  from public.shop_sessions s
  join public.shop_session_counters c on c.shop_id=s.shop_id
  join lateral (
    select history.seq from public.shop_session_state_history history
    where history.shop_id=s.shop_id and history.session_id=s.id and history.to_state='closing'
    order by history.seq desc limit 1
  ) h on true
  join public.closing_attempt_contexts cxt on cxt.shop_id=s.shop_id and cxt.session_id=s.id and cxt.closing_attempt_seq=h.seq
  where s.shop_id=target_shop and s.state='closing'
    and not exists(select 1 from public.stock_counts sc where sc.shop_id=s.shop_id and sc.shop_session_id=s.id and sc.closing_attempt_seq=h.seq and sc.validity='valid')
$function$;

create function private.stock_count_is_blind(target_shop uuid)
returns boolean language sql stable security definer set search_path = '' as $function$
  select exists(select 1 from private.stock_count_blind_window(target_shop))
$function$;

create function public.list_stock_products(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid; result jsonb;
begin
  actor:=private.require_stock_reader(p_shop_id);
  if private.stock_count_is_blind(p_shop_id)
     and exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='worker' and m.revoked_at is null) then
    raise exception 'stock_hidden_during_count' using errcode='P0001';
  end if;
  select private.list_stock_products_unmasked(p_shop_id) into result;
  return result;
end;
$function$;

create function public.list_receiving_lines(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid; result jsonb;
begin
  actor:=private.require_stock_reader(p_shop_id);
  if private.stock_count_is_blind(p_shop_id)
     and exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='worker' and m.revoked_at is null) then
    raise exception 'stock_hidden_during_count' using errcode='P0001';
  end if;
  select private.list_receiving_lines_unmasked(p_shop_id) into result;
  return result;
end;
$function$;

create or replace function public.worker_sync_snapshot(p_shop_id uuid,p_relevant_session_ids uuid[] default '{}',p_relevant_operation_ids uuid[] default '{}',p_relevant_product_ids uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid;
begin
  actor:=private.require_stock_reader(p_shop_id);
  if private.stock_count_is_blind(p_shop_id)
    and exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='worker' and m.revoked_at is null) then
    raise exception 'stock_hidden_during_count' using errcode='P0001';
  end if;
  return private.worker_sync_snapshot_unmasked(p_shop_id,p_relevant_session_ids,p_relevant_operation_ids,p_relevant_product_ids);
end;
$function$;

create function public.list_count_scope(p_shop_id uuid,p_session_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); actor_role public.shop_role; blind record; rows jsonb;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.role into actor_role from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null for share;
  if not found or actor_role<>'worker' then raise exception 'not_authorized' using errcode='42501'; end if;
  select b.* into blind from private.stock_count_blind_window(p_shop_id) b where b.session_id=p_session_id;
  if not found then raise exception 'session_not_closing' using errcode='P0001'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('productId',p.id,'name',p.name,'unitCode',p.unit_code,
    'unitMaxDecimals',u.max_decimals,'isActive',p.is_active) order by p.name,p.id),'[]'::jsonb)
    into rows
    from public.products p join public.units u on u.code=p.unit_code
    where p.shop_id=p_shop_id and p.kind='physical'
      and exists(select 1 from public.inventory_opening_lines l where l.shop_id=p_shop_id and l.product_id=p.id)
      and (p.is_active or coalesce((select sum(m.quantity_delta) from public.inventory_movements m where m.shop_id=p_shop_id and m.product_id=p.id),0)<>0);
  return jsonb_build_object('products',rows,'blindContext',jsonb_build_object('sessionId',blind.session_id,
    'closingAttemptSeq',blind.closing_attempt_seq,'visibilityGeneration',blind.visibility_generation,'contextId',blind.context_id));
end;
$function$;

create function public.worker_sync_snapshot_v3(p_shop_id uuid,p_relevant_session_ids uuid[] default '{}',p_relevant_operation_ids uuid[] default '{}',p_relevant_product_ids uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid; actor_role public.shop_role; base jsonb; blind record; blind_found boolean; stock_visibility jsonb; identity_rows jsonb;
begin
  actor:=private.require_stock_reader(p_shop_id);
  select m.role into actor_role from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  select b.* into blind from private.stock_count_blind_window(p_shop_id) b;
  blind_found:=found;
  base:=private.worker_sync_snapshot_unmasked(p_shop_id,p_relevant_session_ids,p_relevant_operation_ids,p_relevant_product_ids);
  if blind_found and actor_role='worker' then
    select coalesce(jsonb_agg(jsonb_build_object('productId',p.id,'name',p.name,'unitCode',p.unit_code,
      'unitMaxDecimals',u.max_decimals,'isActive',p.is_active) order by p.name,p.id),'[]'::jsonb)
      into identity_rows from public.products p join public.units u on u.code=p.unit_code
      where p.shop_id=p_shop_id and p.kind='physical';
    stock_visibility:=jsonb_build_object('state','blind');
    base:=jsonb_set(base,'{inventory}',jsonb_build_object('visibility','blind','products',identity_rows),true);
  else
    select jsonb_build_object('sessionId',s.id,'state',s.state,'visibilityGeneration',c.visibility_generation,
      'postCount',case when s.state in ('closing','closed') then (
        select jsonb_build_object('countId',sc.id,'closingAttemptSeq',sc.closing_attempt_seq,'visibilityGeneration',sc.visibility_generation)
        from public.stock_counts sc where sc.shop_id=s.shop_id and sc.shop_session_id=s.id and sc.validity='valid'
        order by sc.shop_count_ordinal desc limit 1) else null end)
      into stock_visibility
      from public.shop_sessions s join public.shop_session_counters c on c.shop_id=s.shop_id
      where s.shop_id=p_shop_id and s.state<>'closed';
    if stock_visibility is null then stock_visibility:=jsonb_build_object('state','closed'); end if;
    base:=jsonb_set(base,'{inventory,visibility}',stock_visibility,true);
  end if;
  return jsonb_set(base,'{snapshot_version}','3'::jsonb,true);
end;
$function$;

revoke all on function private.stock_count_blind_window(uuid),private.stock_count_is_blind(uuid),
  private.list_stock_products_unmasked(uuid),private.list_receiving_lines_unmasked(uuid),
  private.worker_sync_snapshot_unmasked(uuid,uuid[],uuid[],uuid[]) from public,anon,authenticated,service_role;
revoke all on function private.stock_count_blind_window(uuid),private.stock_count_is_blind(uuid) from service_role;
revoke all on function public.list_stock_products(uuid),public.list_receiving_lines(uuid),
  public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[]) from public,anon,service_role;
revoke all on function public.list_count_scope(uuid,uuid),public.worker_sync_snapshot_v3(uuid,uuid[],uuid[],uuid[]) from public,anon,service_role;
grant execute on function public.list_count_scope(uuid,uuid),public.worker_sync_snapshot_v3(uuid,uuid[],uuid[],uuid[]) to authenticated;
grant execute on function public.list_stock_products(uuid),public.list_receiving_lines(uuid),
  public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[]) to authenticated;

commit;
