begin;

-- I75 client-side pending-sync gate provenance; historical rows remain unknown (NULL).
alter table public.stock_counts add column local_unsynced_physical_count integer
  check(local_unsynced_physical_count is null or local_unsynced_physical_count>=0);

create or replace function public.stock_count_submit(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  parsed jsonb;
  payload jsonb;
  attempt_result jsonb;
  actor uuid;
  member public.shop_memberships;
  session_row public.shop_sessions;
  current_generation bigint;
  attempt_seq integer;
  closing_history_id uuid;
  stored_context uuid;
  supplied_context jsonb;
  lines jsonb;
  line jsonb;
  product_row public.products;
  unit_precision smallint;
  qty_thousandths bigint;
  ordinal bigint;
  total_physical bigint;
  evaluated_count bigint;
  inserted_count uuid;
  result jsonb;
begin
  parsed:=private.parse_operation_envelope(p_envelope);
  actor:=(select auth.uid());
  if actor is null or (parsed->>'actor_id')::uuid<>actor then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.* into member from public.shop_memberships m where m.shop_id=(parsed->>'shop_id')::uuid
    and m.user_id=actor and m.revoked_at is null for share;
  if not found or member.role<>'worker' then raise exception 'not_authorized' using errcode='42501'; end if;
  if (parsed->>'operation_type') is distinct from 'stock.count_submit'
     or (parsed->>'payload_version')::integer<>1 or jsonb_array_length(parsed->'dependencies')<>0 then
    raise exception 'invalid_envelope' using errcode='22023';
  end if;
  attempt_result:=private.begin_operation(p_envelope,'stock.count_submit');
  if attempt_result->>'kind'<>'execute' then return attempt_result; end if;
  payload:=parsed->'payload';
  if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>5
     or not(payload ? 'countId' and payload ? 'closingAttemptSeq' and payload ? 'blindContext' and payload ? 'localUnsyncedPhysicalCount' and payload ? 'lines')
     or jsonb_typeof(payload->'countId')<>'string'
     or coalesce(payload->>'countId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or jsonb_typeof(payload->'closingAttemptSeq')<>'number'
     or jsonb_typeof(payload->'blindContext')<>'object'
     or jsonb_typeof(payload->'lines')<>'array' then
    return private.finish_operation((parsed->>'shop_id')::uuid,(parsed->>'operation_id')::uuid,'rejected','invalid_count_payload');
  end if;
  if jsonb_typeof(payload->'localUnsyncedPhysicalCount')<>'number' then
    return private.finish_operation((parsed->>'shop_id')::uuid,(parsed->>'operation_id')::uuid,'rejected','invalid_count_payload');
  end if;
  if coalesce(payload->>'localUnsyncedPhysicalCount','') !~ '^(0|[1-9][0-9]{0,9})$' then
    return private.finish_operation((parsed->>'shop_id')::uuid,(parsed->>'operation_id')::uuid,'rejected','invalid_count_payload');
  end if;
  if (payload->>'localUnsyncedPhysicalCount')::numeric>2147483647 then
    return private.finish_operation((parsed->>'shop_id')::uuid,(parsed->>'operation_id')::uuid,'rejected','invalid_count_payload');
  end if;
  if (payload->>'closingAttemptSeq') !~ '^[1-9][0-9]{0,8}$' then
    return private.finish_operation((parsed->>'shop_id')::uuid,(parsed->>'operation_id')::uuid,'rejected','count_scope_changed');
  end if;
  if jsonb_typeof(payload->'blindContext'->'sessionId')<>'string'
     or jsonb_typeof(payload->'blindContext'->'closingAttemptSeq')<>'number'
     or jsonb_typeof(payload->'blindContext'->'visibilityGeneration')<>'number'
     or jsonb_typeof(payload->'blindContext'->'contextId')<>'string' then
    return private.finish_operation((parsed->>'shop_id')::uuid,(parsed->>'operation_id')::uuid,'rejected','blind_context_invalid');
  end if;

  perform 1 from public.shops s where s.id=(parsed->>'shop_id')::uuid for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select s.* into session_row from public.shop_sessions s
    where s.id=(parsed->>'session_id')::uuid and s.shop_id=(parsed->>'shop_id')::uuid for update;
  if not found or session_row.state<>'closing' then
    return private.finish_operation((parsed->>'shop_id')::uuid,(parsed->>'operation_id')::uuid,'rejected','session_not_closing');
  end if;
  select h.seq,h.id into attempt_seq,closing_history_id from public.shop_session_state_history h
    where h.shop_id=session_row.shop_id and h.session_id=session_row.id and h.to_state='closing'
    order by h.seq desc limit 1;
  select c.visibility_generation into current_generation from public.shop_session_counters c where c.shop_id=session_row.shop_id;
  select c.context_id into stored_context from public.closing_attempt_contexts c
    where c.shop_id=session_row.shop_id and c.session_id=session_row.id and c.closing_attempt_seq=attempt_seq;
  supplied_context:=payload->'blindContext';
  if attempt_seq is null or attempt_seq<>(payload->>'closingAttemptSeq')::integer
     or attempt_seq<>(supplied_context->>'closingAttemptSeq')::integer
     or session_row.id is distinct from (supplied_context->>'sessionId')::uuid
     or current_generation<>(supplied_context->>'visibilityGeneration')::bigint
     or stored_context is distinct from (supplied_context->>'contextId')::uuid then
    return private.finish_operation((parsed->>'shop_id')::uuid,(parsed->>'operation_id')::uuid,'rejected','blind_context_invalid');
  end if;
  if exists(select 1 from public.stock_counts c where c.shop_id=session_row.shop_id and c.shop_session_id=session_row.id and c.closing_attempt_seq=attempt_seq) then
    return private.finish_operation((parsed->>'shop_id')::uuid,(parsed->>'operation_id')::uuid,'rejected','count_already_submitted');
  end if;

  -- Lock the complete physical universe, including products expected to be excluded.
  perform p.id from public.products p where p.shop_id=session_row.shop_id and p.kind='physical' order by p.id for share;
  lines:=payload->'lines';
  if jsonb_array_length(lines)>2048 then
    return private.finish_operation(session_row.shop_id,(parsed->>'operation_id')::uuid,'rejected','count_scope_changed');
  end if;
  if exists(
    select 1 from jsonb_array_elements(lines) e(value)
    where jsonb_typeof(e.value)<>'object' or (select count(*) from jsonb_object_keys(e.value))<>4
      or not(e.value ? 'productId' and e.value ? 'unitCode' and e.value ? 'entryMarker' and e.value ? 'countedQuantityThousandths')
      or jsonb_typeof(e.value->'productId')<>'string'
      or coalesce(e.value->>'productId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      or jsonb_typeof(e.value->'unitCode')<>'string'
      or jsonb_typeof(e.value->'entryMarker')<>'string'
      or jsonb_typeof(e.value->'countedQuantityThousandths')<>'string'
      or coalesce(e.value->>'countedQuantityThousandths','') !~ '^(0|[1-9][0-9]{0,13})$'
  ) or (select count(*) from jsonb_array_elements(lines))<>(select count(distinct lower(e.value->>'productId')) from jsonb_array_elements(lines) e(value)) then
    return private.finish_operation(session_row.shop_id,(parsed->>'operation_id')::uuid,'rejected','stock_count_incomplete');
  end if;
  select count(*) into total_physical from public.products p where p.shop_id=session_row.shop_id and p.kind='physical';
  select count(*) into evaluated_count from public.products p
    where p.shop_id=session_row.shop_id and p.kind='physical'
      and exists(select 1 from public.inventory_opening_lines o where o.shop_id=p.shop_id and o.product_id=p.id)
      and (p.is_active or coalesce((select sum(m.quantity_delta) from public.inventory_movements m where m.shop_id=p.shop_id and m.product_id=p.id),0)<>0);
  if jsonb_array_length(lines)<>evaluated_count
    or exists(select p.id from public.products p where p.shop_id=session_row.shop_id and p.kind='physical'
      and exists(select 1 from public.inventory_opening_lines o where o.shop_id=p.shop_id and o.product_id=p.id)
      and (p.is_active or coalesce((select sum(m.quantity_delta) from public.inventory_movements m where m.shop_id=p.shop_id and m.product_id=p.id),0)<>0)
     except select (e.value->>'productId')::uuid from jsonb_array_elements(lines) e(value))
    or exists(select (e.value->>'productId')::uuid from jsonb_array_elements(lines) e(value)
     except select p.id from public.products p where p.shop_id=session_row.shop_id and p.kind='physical'
      and exists(select 1 from public.inventory_opening_lines o where o.shop_id=p.shop_id and o.product_id=p.id)
      and (p.is_active or coalesce((select sum(m.quantity_delta) from public.inventory_movements m where m.shop_id=p.shop_id and m.product_id=p.id),0)<>0)) then
    return private.finish_operation(session_row.shop_id,(parsed->>'operation_id')::uuid,'rejected','stock_count_incomplete');
  end if;

  -- Validate every row before writing any count evidence so a malformed line cannot leave a partial count.
  for line in select value from jsonb_array_elements(lines) e(value) loop
    select p.* into product_row from public.products p where p.shop_id=session_row.shop_id and p.id=(line->>'productId')::uuid and p.kind='physical';
    if not found or product_row.unit_code is distinct from line->>'unitCode' then
      return private.finish_operation(session_row.shop_id,(parsed->>'operation_id')::uuid,'rejected','count_scope_changed');
    end if;
    select u.max_decimals into unit_precision from public.units u where u.code=product_row.unit_code;
    qty_thousandths:=(line->>'countedQuantityThousandths')::bigint;
    if qty_thousandths>99999999999999 or qty_thousandths % power(10::numeric,3-unit_precision)<>0 then
      return private.finish_operation(session_row.shop_id,(parsed->>'operation_id')::uuid,'rejected','quantity_invalid_for_unit');
    end if;
    if (line->>'entryMarker') not in ('entered','zero_confirmed')
       or ((line->>'entryMarker')='zero_confirmed' and qty_thousandths<>0)
       or ((line->>'entryMarker')='entered' and qty_thousandths=0) then
      return private.finish_operation(session_row.shop_id,(parsed->>'operation_id')::uuid,'rejected','stock_count_incomplete');
    end if;
  end loop;

  update public.shop_session_counters set last_count_ordinal=last_count_ordinal+1
    where shop_id=session_row.shop_id returning last_count_ordinal into ordinal;
  if not found then raise exception 'session counter missing' using errcode='23514'; end if;
  perform set_config('avyl.stock_count_write','trusted',true);
  inserted_count:=(payload->>'countId')::uuid;
  insert into public.stock_counts(id,shop_id,shop_session_id,closing_attempt_seq,closing_history_id,operation_id,
    shop_count_ordinal,visibility_generation,blind_context_id,actor_user_id,actor_membership_id,device_id,local_unsynced_physical_count)
  values(inserted_count,session_row.shop_id,session_row.id,attempt_seq,closing_history_id,(parsed->>'operation_id')::uuid,
    ordinal,current_generation,stored_context,actor,member.id,(parsed->>'device_id')::uuid,(payload->>'localUnsyncedPhysicalCount')::integer);
  for line in select value from jsonb_array_elements(lines) e(value) loop
    select p.* into product_row from public.products p where p.shop_id=session_row.shop_id and p.id=(line->>'productId')::uuid and p.kind='physical';
    qty_thousandths:=(line->>'countedQuantityThousandths')::bigint;
    insert into public.stock_count_lines(shop_id,count_id,product_id,unit_code,expected_quantity,counted_quantity,entry_marker)
    select session_row.shop_id,inserted_count,product_row.id,product_row.unit_code,
      coalesce((select sum(m.quantity_delta) from public.inventory_movements m where m.shop_id=session_row.shop_id and m.product_id=product_row.id),0),
      qty_thousandths::numeric/1000,(line->>'entryMarker');
  end loop;
  insert into public.stock_count_scope_exclusions(shop_id,count_id,product_id,exclusion_reason,evaluated_expected_quantity)
  select session_row.shop_id,inserted_count,p.id,
    case when not exists(select 1 from public.inventory_opening_lines o where o.shop_id=p.shop_id and o.product_id=p.id)
      then 'not_initialized' else 'inactive_zero_expected' end,
    0
  from public.products p where p.shop_id=session_row.shop_id and p.kind='physical'
    and not exists(select 1 from public.stock_count_lines l where l.shop_id=session_row.shop_id and l.count_id=inserted_count and l.product_id=p.id);
  perform set_config('avyl.stock_count_write','untrusted',true);
  return private.finish_operation(session_row.shop_id,(parsed->>'operation_id')::uuid,'accepted','stock_count_recorded',
    jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','stock_count','id',inserted_count))));
end;
$function$;

revoke all on function public.stock_count_submit(jsonb) from public,anon,service_role;
grant execute on function public.stock_count_submit(jsonb) to authenticated;

commit;
