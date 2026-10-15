begin;

create or replace function public.worker_sync_snapshot_v3(
  p_shop_id uuid,
  p_relevant_session_ids uuid[] default '{}',
  p_relevant_operation_ids uuid[] default '{}',
  p_relevant_product_ids uuid[] default '{}'
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  actor uuid; actor_role public.shop_role; base jsonb; blind record; blind_found boolean;
  stock_visibility jsonb; identity_rows jsonb; session_row public.shop_sessions;
  current_generation bigint; latest_attempt integer; has_unknown_order boolean;
begin
  actor:=private.require_stock_reader(p_shop_id);
  select m.role into actor_role from public.shop_memberships m
    where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  select b.* into blind from private.stock_count_blind_window(p_shop_id) b;
  blind_found:=found;
  base:=private.worker_sync_snapshot_unmasked(p_shop_id,p_relevant_session_ids,p_relevant_operation_ids,p_relevant_product_ids);
  if blind_found and actor_role='worker' then
    select coalesce(jsonb_agg(jsonb_build_object('productId',p.id,'name',p.name,'unitCode',p.unit_code,
      'unitMaxDecimals',u.max_decimals,'isActive',p.is_active) order by p.name,p.id),'[]'::jsonb)
      into identity_rows from public.products p join public.units u on u.code=p.unit_code
      where p.shop_id=p_shop_id and p.kind='physical';
    return jsonb_set(jsonb_set(base,'{inventory}',jsonb_build_object('visibility',jsonb_build_object(
      'state','closing','sessionId',blind.session_id,'visibilityGeneration',blind.visibility_generation,
      'postCount',null),'products',identity_rows),true),'{snapshot_version}','3'::jsonb,true);
  end if;

  select s.* into session_row from public.shop_sessions s
    where s.shop_id=p_shop_id and s.state<>'closed' limit 1;
  select c.visibility_generation into current_generation from public.shop_session_counters c where c.shop_id=p_shop_id;
  if session_row.id is not null then
    select h.seq into latest_attempt from public.shop_session_state_history h
      where h.shop_id=p_shop_id and h.session_id=session_row.id and h.to_state='closing'
      order by h.seq desc limit 1;
    stock_visibility:=jsonb_build_object('sessionId',session_row.id,'state',session_row.state,
      'visibilityGeneration',current_generation,'postCount',case when latest_attempt is not null then (
        select jsonb_build_object('countId',c.id,'closingAttemptSeq',c.closing_attempt_seq,
          'visibilityGeneration',c.visibility_generation)
        from public.stock_counts c where c.shop_id=p_shop_id and c.shop_session_id=session_row.id
          and c.closing_attempt_seq=latest_attempt and c.validity='valid'
        limit 1) else null end);
  else
    select exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.session_order_basis='unknown')
      into has_unknown_order;
    if not has_unknown_order then
      select s.* into session_row from public.shop_sessions s where s.shop_id=p_shop_id
        order by s.session_ordinal desc limit 1;
    end if;
    if session_row.id is not null then
      select h.seq into latest_attempt from public.shop_session_state_history h
        where h.shop_id=p_shop_id and h.session_id=session_row.id and h.to_state='closing'
        order by h.seq desc limit 1;
      stock_visibility:=jsonb_build_object('sessionId',session_row.id,'state','closed',
        'visibilityGeneration',current_generation,'postCount',case when latest_attempt is not null then (
          select jsonb_build_object('countId',c.id,'closingAttemptSeq',c.closing_attempt_seq,
            'visibilityGeneration',c.visibility_generation)
          from public.stock_counts c where c.shop_id=p_shop_id and c.shop_session_id=session_row.id
            and c.closing_attempt_seq=latest_attempt and c.validity='valid'
          limit 1) else null end);
    else
      stock_visibility:=jsonb_build_object('state','closed');
    end if;
  end if;
  if actor_role='worker' and (stock_visibility->>'state'='closed') and
     (stock_visibility->'postCount' is null or stock_visibility->'postCount'='null'::jsonb) then
    select coalesce(jsonb_agg(jsonb_build_object('productId',p.id,'name',p.name,'unitCode',p.unit_code,
      'unitMaxDecimals',u.max_decimals,'isActive',p.is_active) order by p.name,p.id),'[]'::jsonb)
      into identity_rows from public.products p join public.units u on u.code=p.unit_code
      where p.shop_id=p_shop_id and p.kind='physical';
    base:=jsonb_set(base,'{inventory}',jsonb_build_object('visibility',stock_visibility,'products',identity_rows),true);
  else
    base:=jsonb_set(base,'{inventory,visibility}',stock_visibility,true);
  end if;
  return jsonb_set(base,'{snapshot_version}','3'::jsonb,true);
end;
$function$;

create or replace function public.get_stock_count_result(p_shop_id uuid,p_count_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); member public.shop_memberships; c public.stock_counts;
  s public.shop_sessions; current_attempt integer; current_generation bigint; rows jsonb;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.* into member from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  if not found or member.role<>'worker' then raise exception 'not_authorized' using errcode='42501'; end if;
  select x.* into c from public.stock_counts x where x.shop_id=p_shop_id and x.id=p_count_id and x.actor_user_id=actor and x.validity='valid';
  if not found then return jsonb_build_object('visibility','blind'); end if;
  select x.* into s from public.shop_sessions x where x.id=c.shop_session_id and x.shop_id=p_shop_id;
  if not found or exists(select 1 from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=s.id and h.seq>c.closing_attempt_seq and h.to_state='active') then
    return jsonb_build_object('visibility','blind');
  end if;
  select h.seq into current_attempt from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=s.id and h.to_state='closing' order by h.seq desc limit 1;
  select x.visibility_generation into current_generation from public.shop_session_counters x where x.shop_id=p_shop_id;
  if current_attempt<>c.closing_attempt_seq or (s.state='closing' and current_generation<>c.visibility_generation) or s.state not in ('closing','closed') then
    return jsonb_build_object('visibility','blind');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('productId',l.product_id,'productName',p.name,'unitCode',l.unit_code,
    'unitMaxDecimals',u.max_decimals,'expectedThousandths',(l.expected_quantity*1000)::bigint::text,
    'countedThousandths',(l.counted_quantity*1000)::bigint::text,
    'differenceThousandths',(l.difference*1000)::bigint::text) order by l.product_id),'[]'::jsonb)
    into rows from public.stock_count_lines l join public.products p on p.id=l.product_id and p.shop_id=l.shop_id
      join public.units u on u.code=l.unit_code where l.shop_id=p_shop_id and l.count_id=c.id;
  return jsonb_build_object('visibility','revealed_post_window','countId',c.id,'sessionId',c.shop_session_id,
    'closingAttemptSeq',c.closing_attempt_seq,'visibilityGeneration',c.visibility_generation,'lines',rows);
end;
$function$;

revoke all on function public.worker_sync_snapshot_v3(uuid,uuid[],uuid[],uuid[]) from public,anon,service_role;
grant execute on function public.worker_sync_snapshot_v3(uuid,uuid[],uuid[],uuid[]) to authenticated;
revoke all on function public.get_stock_count_result(uuid,uuid) from public,anon,service_role;
grant execute on function public.get_stock_count_result(uuid,uuid) to authenticated;

commit;
