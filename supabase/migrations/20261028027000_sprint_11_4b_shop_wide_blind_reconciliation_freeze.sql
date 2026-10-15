begin;
-- Preserve the frozen reconciliation operation and extend its blind-window guard
-- to the current shop session under the already-required shop serialization lock.
create or replace function public.stock_reconciliation_decide(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare parsed jsonb; payload jsonb; started jsonb; actor uuid; member public.shop_memberships;
  op public.operations; count_row public.stock_counts; session_row public.shop_sessions;
  item jsonb; line_row public.stock_count_lines; product_ids uuid[]; v_product_id uuid;
  result_code text; decision_id uuid; dline_id uuid; line_count integer; seen numeric; delta numeric;
  is_superseded boolean; unresolved boolean; attempt_seq integer; generation bigint;
begin
  actor:=(select auth.uid());
  parsed:=private.parse_operation_envelope(p_envelope);
  if actor is null or actor<>(parsed->>'actor_id')::uuid then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.* into member from public.shop_memberships m where m.shop_id=(parsed->>'shop_id')::uuid
    and m.user_id=actor and m.revoked_at is null for share;
  if not found or member.role<>'owner' then raise exception 'not_authorized' using errcode='42501'; end if;
  if parsed->>'operation_type' is distinct from 'stock.reconciliation_decide'
     or (parsed->>'payload_version')::integer<>1 or jsonb_array_length(parsed->'dependencies')<>0 then
    raise exception 'invalid_envelope' using errcode='22023';
  end if;
  started:=private.begin_operation(p_envelope,'stock.reconciliation_decide');
  if started->>'kind'<>'execute' then return started; end if;
  payload:=parsed->'payload';
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>3
     or not(payload?'decisionId' and payload?'countId' and payload?'lines')
     or not private.inventory_uuid(payload->>'decisionId') or not private.inventory_uuid(payload->>'countId')
     or jsonb_typeof(payload->'lines')<>'array' or jsonb_array_length(payload->'lines') not between 1 and 100 then
    return private.finish_operation((parsed->>'shop_id')::uuid,(parsed->>'operation_id')::uuid,'rejected','invalid_payload');
  end if;
  select o.* into op from public.operations o where o.shop_id=(parsed->>'shop_id')::uuid
    and o.operation_id=(parsed->>'operation_id')::uuid;
  if op.actor_role<>'owner' or op.shop_session_id<>(parsed->>'session_id')::uuid then
    return private.finish_operation(op.shop_id,op.operation_id,'rejected','not_authorized');
  end if;
  if exists(select 1 from jsonb_array_elements(payload->'lines') x(value)
    where jsonb_typeof(x.value)<>'object'
      or (select count(*) from jsonb_object_keys(x.value))<>5
      or not(x.value?'decisionLineId' and x.value?'countLineProductId' and x.value?'decision'
        and x.value?'seenDifferenceThousandths' and x.value?'reasonCode')
      or x.value->>'decision' not in ('approve','reject')
      or x.value->>'reasonCode' not in ('count_confirmed','not_adjusted','other_recorded_stock')
      or x.value->>'seenDifferenceThousandths' !~ '^-?[0-9]+$'
      or not private.inventory_uuid(x.value->>'decisionLineId')
      or not private.inventory_uuid(x.value->>'countLineProductId'))
     or (select count(distinct x.value->>'countLineProductId') from jsonb_array_elements(payload->'lines') x(value))<>jsonb_array_length(payload->'lines') then
    return private.finish_operation(op.shop_id,op.operation_id,'rejected','invalid_payload');
  end if;
  perform 1 from public.shops s where s.id=op.shop_id for share;
  -- The shop lock serializes this check against every session transition.
  -- A newer session may be in its blind count even when this line belongs to
  -- an older CLOSED session, so the freeze is shop-wide.
  if exists(select 1 from private.stock_count_blind_window(op.shop_id)) then
    return private.finish_operation(op.shop_id,op.operation_id,'needs_attention','reconciliation_unavailable_during_count');
  end if;
  select c.* into count_row from public.stock_counts c where c.shop_id=op.shop_id and c.id=(payload->>'countId')::uuid;
  if not found or count_row.shop_session_id<>op.shop_session_id then
    return private.finish_operation(op.shop_id,op.operation_id,'rejected','count_invalidated');
  end if;
  select s.* into session_row from public.shop_sessions s where s.id=count_row.shop_session_id and s.shop_id=op.shop_id for update;
  if not found then
    return private.finish_operation(op.shop_id,op.operation_id,'rejected','session_not_closing');
  end if;
  if exists(select 1 from public.shop_session_state_history h where h.session_id=count_row.shop_session_id
    and h.shop_id=op.shop_id and h.seq>count_row.closing_attempt_seq and h.to_state='active') then
    return private.finish_operation(op.shop_id,op.operation_id,'rejected','count_invalidated');
  end if;
  if session_row.state not in ('closing','closed') then
    return private.finish_operation(op.shop_id,op.operation_id,'rejected','session_not_closing');
  end if;
  select array_agg(distinct x.value->>'countLineProductId' order by x.value->>'countLineProductId')::uuid[]
    into product_ids from jsonb_array_elements(payload->'lines') x(value);
  perform p.id from public.products p where p.shop_id=op.shop_id and p.id=any(product_ids) order by p.id for update;
  select h.seq into attempt_seq from public.shop_session_state_history h
    where h.shop_id=op.shop_id and h.session_id=session_row.id and h.to_state='closing' order by h.seq desc limit 1;
  if session_row.state='closing' and attempt_seq=count_row.closing_attempt_seq
     and not exists(select 1 from public.stock_counts c where c.shop_id=op.shop_id and c.shop_session_id=session_row.id
       and c.closing_attempt_seq=attempt_seq and c.validity='valid') then
    return private.finish_operation(op.shop_id,op.operation_id,'needs_attention','reconciliation_unavailable_during_count');
  end if;
  select c.visibility_generation into generation from public.shop_session_counters c where c.shop_id=op.shop_id;
  decision_id:=(payload->>'decisionId')::uuid;
  if exists(select 1 from public.stock_reconciliation_decisions d where d.shop_id=op.shop_id and d.operation_id=op.operation_id)
    or exists(select 1 from public.stock_reconciliation_decision_lines dl where dl.shop_id=op.shop_id
      and dl.id in (select (x.value->>'decisionLineId')::uuid from jsonb_array_elements(payload->'lines') x(value))) then
    return private.finish_operation(op.shop_id,op.operation_id,'rejected','line_already_decided');
  end if;
  -- Validation pass: discover and check every line before writing any decision fact.
  for item in select x.value from jsonb_array_elements(payload->'lines') x(value)
      order by (x.value->>'countLineProductId')::uuid loop
    v_product_id:=(item->>'countLineProductId')::uuid;
    select l.* into line_row from public.stock_count_lines l where l.shop_id=op.shop_id and l.count_id=count_row.id and l.product_id=v_product_id;
    if not found then result_code:='count_invalidated'; exit; end if;
    seen:=(item->>'seenDifferenceThousandths')::numeric/1000;
    if seen<>line_row.difference then result_code:='difference_mismatch'; exit; end if;
    if not line_row.is_decidable then result_code:='line_not_decidable'; exit; end if;
    if exists(select 1 from public.stock_reconciliation_decision_lines dl where dl.shop_id=op.shop_id and dl.count_id=count_row.id and dl.product_id=v_product_id) then result_code:='line_already_decided'; exit; end if;
    select exists(
      select 1 from public.stock_counts newer join public.stock_count_lines nl on nl.shop_id=newer.shop_id and nl.count_id=newer.id and nl.product_id=v_product_id
        where newer.shop_id=op.shop_id and newer.shop_count_ordinal>count_row.shop_count_ordinal and newer.validity='valid'
      union all
      select 1 from public.stock_counts newer join public.stock_count_scope_exclusions ex on ex.shop_id=newer.shop_id and ex.count_id=newer.id and ex.product_id=v_product_id
        where newer.shop_id=op.shop_id and newer.shop_count_ordinal>count_row.shop_count_ordinal and newer.validity='valid' and ex.exclusion_reason='inactive_zero_expected'
    ) into is_superseded;
    if is_superseded then result_code:='line_superseded'; exit; end if;
    select exists(select 1 from public.stock_count_line_unresolved_ops u where u.shop_id=op.shop_id and u.count_id=count_row.id and u.count_line_product_id=v_product_id)
      or exists(select 1 from public.stock_unresolved_physical_op_association_view v where v.shop_id=op.shop_id and v.count_id=count_row.id and v.product_id=v_product_id and not v.represented_by_count_adjustment)
      into unresolved;
    if unresolved then result_code:='line_needs_attention'; exit; end if;
  end loop;
  if result_code is not null then
    if result_code='line_needs_attention' then
      return private.finish_operation(op.shop_id,op.operation_id,'needs_attention',result_code);
    end if;
    return private.finish_operation(op.shop_id,op.operation_id,'rejected',result_code);
  end if;
  perform set_config('avyl.stock_count_write','trusted',true);
  insert into public.stock_reconciliation_decisions(shop_id,id,count_id,operation_id,actor_user_id,actor_membership_id)
    values(op.shop_id,decision_id,count_row.id,op.operation_id,actor,member.id);
  -- Commit pass: the sorted product set is locked and all lines were validated.
  for item in select x.value from jsonb_array_elements(payload->'lines') x(value)
      order by (x.value->>'countLineProductId')::uuid loop
    v_product_id:=(item->>'countLineProductId')::uuid;
    select l.* into line_row from public.stock_count_lines l where l.shop_id=op.shop_id and l.count_id=count_row.id and l.product_id=v_product_id;
    dline_id:=(item->>'decisionLineId')::uuid;
    delta:=case when item->>'decision'='approve' then line_row.difference else null end;
    insert into public.stock_reconciliation_decision_lines(shop_id,id,decision_id,count_id,product_id,unit_code,difference,is_decidable,decision,approved_delta,reason_code)
      values(op.shop_id,dline_id,decision_id,count_row.id,v_product_id,line_row.unit_code,line_row.difference,true,item->>'decision',delta,item->>'reasonCode');
    if item->>'decision'='approve' then
      perform set_config('avyl.inventory_write',op.shop_id::text||':'||op.operation_id::text,true);
      insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
        reconciliation_line_id,operation_id,shop_session_id,actor_user_id)
      values(op.shop_id,v_product_id,'physical',line_row.unit_code,line_row.difference,'count_adjustment',dline_id,
        op.operation_id,count_row.shop_session_id,actor);
    end if;
  end loop;
  if result_code is not null then raise exception '%',result_code using errcode='P0001'; end if;
  return private.finish_operation(op.shop_id,op.operation_id,'accepted','reconciliation_decided',
    jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','stock_reconciliation_decision','id',decision_id))));
exception when sqlstate 'P0001' then
  -- A validation failure after tentative writes must roll back the entire operation.
  raise;
end;
$function$;
commit;
