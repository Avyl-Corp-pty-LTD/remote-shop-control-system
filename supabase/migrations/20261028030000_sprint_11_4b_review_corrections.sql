begin;

-- Unresolved operation payloads are not canonical inventory truth. Preserve a
-- safe association when quantity provenance is malformed, and block the line
-- from reconciliation without blocking the physical count itself.
alter table public.stock_count_line_unresolved_ops
  alter column derived_physical_quantity drop not null,
  add column quantity_provenance_status text not null default 'parsed'
    check (quantity_provenance_status in ('parsed','unparseable'));
alter table public.stock_count_line_unresolved_ops
  drop constraint stock_count_line_unresolved_ops_derived_physical_quantity_check,
  add constraint stock_count_line_unresolved_ops_quantity_provenance_check
    check ((quantity_provenance_status='parsed' and derived_physical_quantity is not null and derived_physical_quantity>0)
        or (quantity_provenance_status='unparseable' and derived_physical_quantity is null));

create function private.stock_operation_quantity_provenance(payload jsonb, target_product uuid)
returns table(derived_quantity numeric, provenance_status text)
language plpgsql immutable set search_path = '' as $function$
declare line_value jsonb; raw_quantity text; total_thousandths numeric:=0; found_product boolean:=false;
begin
  if jsonb_typeof(payload->'lines') is distinct from 'array' then
    return query select null::numeric,'unparseable'::text;
    return;
  end if;
  for line_value in select x.value from jsonb_array_elements(payload->'lines') x(value)
    where x.value->>'productId'=target_product::text
      and coalesce(x.value->>'productKind','physical')='physical'
  loop
    found_product:=true;
    raw_quantity:=line_value->>'quantityThousandths';
    if raw_quantity is null or raw_quantity !~ '^[0-9]{1,14}$' then
      return query select null::numeric,'unparseable'::text;
      return;
    end if;
    total_thousandths:=total_thousandths+raw_quantity::numeric;
    if total_thousandths>99999999999999 then
      return query select null::numeric,'unparseable'::text;
      return;
    end if;
  end loop;
  if not found_product or total_thousandths<=0 then
    return query select null::numeric,'unparseable'::text;
  else
    return query select total_thousandths/1000,'parsed'::text;
  end if;
exception when others then
  return query select null::numeric,'unparseable'::text;
end;
$function$;

create or replace function private.capture_stock_count_unresolved_ops()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare count_row public.stock_counts; op record; quantity_row record;
begin
  select c.* into count_row from public.stock_counts c where c.shop_id=new.shop_id and c.id=new.count_id;
  for op in
    select o.operation_id,o.operation_type,o.semantic_hash,o.shop_session_id,o.state,o.result_code,pl.payload
    from public.operations o
    join public.operation_payloads pl on pl.shop_id=o.shop_id and pl.operation_id=o.operation_id
    join public.shop_sessions os on os.id=o.shop_session_id and os.shop_id=o.shop_id
    join public.shop_sessions cs on cs.id=count_row.shop_session_id and cs.shop_id=count_row.shop_id
    where o.shop_id=new.shop_id and o.operation_type='sale.create'
      and o.state in ('needs_attention','awaiting_dependencies','rejected')
      and (os.session_ordinal is null or cs.session_ordinal is null or os.session_ordinal<=cs.session_ordinal)
      and exists(select 1 from jsonb_array_elements(case when jsonb_typeof(pl.payload->'lines')='array'
        then pl.payload->'lines' else '[]'::jsonb end) l(value)
        where l.value->>'productId'=new.product_id::text
          and coalesce(l.value->>'productKind','physical')='physical')
  loop
    select * into quantity_row from private.stock_operation_quantity_provenance(op.payload,new.product_id);
    insert into public.stock_count_line_unresolved_ops(shop_id,count_id,count_line_product_id,operation_id,
      operation_type,payload_semantic_hash,product_id,derived_physical_quantity,original_session_id,
      observed_state,observed_result_code,quantity_provenance_status)
    values(new.shop_id,new.count_id,new.product_id,op.operation_id,op.operation_type,op.semantic_hash,
      new.product_id,quantity_row.derived_quantity,op.shop_session_id,op.state,
      coalesce(op.result_code,'unknown'),quantity_row.provenance_status)
    on conflict do nothing;
  end loop;
  return new;
end;
$function$;

create or replace view public.stock_unresolved_physical_op_association_view
with (security_barrier=true) as
select o.shop_id,o.operation_id,o.operation_type,o.semantic_hash as payload_semantic_hash,
  p.id as product_id,q.derived_quantity as derived_physical_quantity,
  o.shop_session_id as original_session_id,o.state as current_state,o.result_code as current_result_code,
  c.id as count_id,cl.product_id as count_line_product_id,cl.difference,
  exists(select 1 from public.stock_reconciliation_decision_lines dl
    join public.stock_reconciliation_decisions d on d.shop_id=dl.shop_id and d.id=dl.decision_id
    where dl.shop_id=c.shop_id and dl.count_id=c.id and dl.product_id=p.id
      and dl.decision='approve' and dl.approved_delta<>0) as represented_by_count_adjustment,
  os.session_ordinal as operation_session_ordinal,cs.session_ordinal as count_session_ordinal,
  (os.session_ordinal is null or cs.session_ordinal is null) as session_order_unknown,
  q.provenance_status as quantity_provenance_status
from public.operations o
join public.operation_payloads pl on pl.shop_id=o.shop_id and pl.operation_id=o.operation_id
join public.shop_sessions os on os.id=o.shop_session_id and os.shop_id=o.shop_id
join public.stock_counts c on c.shop_id=o.shop_id
join public.shop_sessions cs on cs.id=c.shop_session_id and cs.shop_id=c.shop_id
join public.stock_count_lines cl on cl.shop_id=c.shop_id and cl.count_id=c.id
join public.products p on p.id=cl.product_id and p.shop_id=o.shop_id and p.kind='physical'
cross join lateral private.stock_operation_quantity_provenance(pl.payload,p.id) q
where o.operation_type='sale.create' and o.state in ('needs_attention','awaiting_dependencies','rejected')
  and (os.session_ordinal is null or cs.session_ordinal is null or os.session_ordinal<=cs.session_ordinal)
  and exists(select 1 from jsonb_array_elements(case when jsonb_typeof(pl.payload->'lines')='array'
    then pl.payload->'lines' else '[]'::jsonb end) l(value)
    where l.value->>'productId'=p.id::text
      and coalesce(l.value->>'productKind','physical')='physical');

-- A resume is derived from immutable session history. Such a count retains its
-- evidence but cannot supersede a line in another count.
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
  if exists(select 1 from private.stock_count_blind_window(op.shop_id)) then
    return private.finish_operation(op.shop_id,op.operation_id,'needs_attention','reconciliation_unavailable_during_count');
  end if;
  select c.* into count_row from public.stock_counts c where c.shop_id=op.shop_id and c.id=(payload->>'countId')::uuid;
  if not found or count_row.shop_session_id<>op.shop_session_id then
    return private.finish_operation(op.shop_id,op.operation_id,'rejected','count_invalidated');
  end if;
  select s.* into session_row from public.shop_sessions s where s.id=count_row.shop_session_id and s.shop_id=op.shop_id for update;
  if not found then return private.finish_operation(op.shop_id,op.operation_id,'rejected','session_not_closing'); end if;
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
          and not exists(select 1 from public.shop_session_state_history rh where rh.shop_id=newer.shop_id and rh.session_id=newer.shop_session_id and rh.seq>newer.closing_attempt_seq and rh.to_state='active')
      union all
      select 1 from public.stock_counts newer join public.stock_count_scope_exclusions ex on ex.shop_id=newer.shop_id and ex.count_id=newer.id and ex.product_id=v_product_id
        where newer.shop_id=op.shop_id and newer.shop_count_ordinal>count_row.shop_count_ordinal and newer.validity='valid' and ex.exclusion_reason='inactive_zero_expected'
          and not exists(select 1 from public.shop_session_state_history rh where rh.shop_id=newer.shop_id and rh.session_id=newer.shop_session_id and rh.seq>newer.closing_attempt_seq and rh.to_state='active')
    ) into is_superseded;
    if is_superseded then result_code:='line_superseded'; exit; end if;
    select exists(select 1 from public.stock_count_line_unresolved_ops u where u.shop_id=op.shop_id and u.count_id=count_row.id and u.count_line_product_id=v_product_id)
      or exists(select 1 from public.stock_unresolved_physical_op_association_view v where v.shop_id=op.shop_id and v.count_id=count_row.id and v.product_id=v_product_id and not v.represented_by_count_adjustment)
      into unresolved;
    if unresolved then result_code:='line_needs_attention'; exit; end if;
  end loop;
  if result_code is not null then
    if result_code='line_needs_attention' then return private.finish_operation(op.shop_id,op.operation_id,'needs_attention',result_code); end if;
    return private.finish_operation(op.shop_id,op.operation_id,'rejected',result_code);
  end if;
  perform set_config('avyl.stock_count_write','trusted',true);
  insert into public.stock_reconciliation_decisions(shop_id,id,count_id,operation_id,actor_user_id,actor_membership_id)
    values(op.shop_id,decision_id,count_row.id,op.operation_id,actor,member.id);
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
exception when sqlstate 'P0001' then raise;
end;
$function$;

-- Owner-only, normalized context for the unresolved operations that block a
-- line. Raw payload, actor and payment/tender fields are intentionally absent.
create or replace function public.list_stock_reconciliation(p_shop_id uuid)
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
        when exists(select 1 from public.stock_count_line_unresolved_ops x where x.shop_id=l.shop_id and x.count_id=l.count_id and x.count_line_product_id=l.product_id)
          or exists(select 1 from public.stock_unresolved_physical_op_association_view x where x.shop_id=l.shop_id and x.count_id=l.count_id and x.product_id=l.product_id and not x.represented_by_count_adjustment) then 'pending_investigation'
        when exists(select 1 from public.stock_counts n join public.stock_count_lines nl on nl.shop_id=n.shop_id and nl.count_id=n.id and nl.product_id=l.product_id where n.shop_id=l.shop_id and n.validity='valid' and n.shop_count_ordinal>c.shop_count_ordinal and not exists(select 1 from public.shop_session_state_history rh where rh.shop_id=n.shop_id and rh.session_id=n.shop_session_id and rh.seq>n.closing_attempt_seq and rh.to_state='active'))
          or exists(select 1 from public.stock_counts n join public.stock_count_scope_exclusions x on x.shop_id=n.shop_id and x.count_id=n.id and x.product_id=l.product_id and x.exclusion_reason='inactive_zero_expected' where n.shop_id=l.shop_id and n.validity='valid' and n.shop_count_ordinal>c.shop_count_ordinal and not exists(select 1 from public.shop_session_state_history rh where rh.shop_id=n.shop_id and rh.session_id=n.shop_session_id and rh.seq>n.closing_attempt_seq and rh.to_state='active')) then 'superseded'
        else 'pending' end,
      'decisionReason',(select d.reason_code from public.stock_reconciliation_decision_lines d where d.shop_id=l.shop_id and d.count_id=l.count_id and d.product_id=l.product_id limit 1),
      'unresolvedOperations',coalesce((
        select jsonb_agg(jsonb_build_object('operationId',ctx.operation_id,'operationType',ctx.operation_type,
          'productId',ctx.product_id,'derivedPhysicalQuantityThousandths',
          case when ctx.derived_physical_quantity is null then null else (ctx.derived_physical_quantity*1000)::bigint::text end,
          'quantityProvenanceStatus',ctx.quantity_provenance_status,'originalSessionId',ctx.original_session_id,
          'observedState',ctx.observed_state,'observedResultCode',ctx.observed_result_code,
          'currentState',ctx.current_state,'currentResultCode',ctx.current_result_code) order by ctx.operation_id)
        from (
          select x.operation_id,x.operation_type,x.product_id,x.derived_physical_quantity,
            x.quantity_provenance_status,x.original_session_id,x.observed_state,x.observed_result_code,
            o.state as current_state,o.result_code as current_result_code
          from public.stock_count_line_unresolved_ops x join public.operations o on o.shop_id=x.shop_id and o.operation_id=x.operation_id
          where x.shop_id=l.shop_id and x.count_id=l.count_id and x.count_line_product_id=l.product_id
          union all
          select v.operation_id,v.operation_type,v.product_id,v.derived_physical_quantity,
            v.quantity_provenance_status,v.original_session_id,v.current_state,v.current_result_code,
            v.current_state,v.current_result_code
          from public.stock_unresolved_physical_op_association_view v
          where v.shop_id=l.shop_id and v.count_id=l.count_id and v.product_id=l.product_id
            and not exists(select 1 from public.stock_count_line_unresolved_ops x where x.shop_id=v.shop_id and x.count_id=v.count_id and x.count_line_product_id=v.product_id and x.operation_id=v.operation_id)
        ) ctx),'[]'::jsonb)
    ) order by p.name,l.product_id) from public.stock_count_lines l
      join public.products p on p.id=l.product_id and p.shop_id=l.shop_id
      join public.units u on u.code=l.unit_code where l.shop_id=c.shop_id and l.count_id=c.id),'[]'::jsonb)
  ) order by c.shop_count_ordinal desc)) into result
  from public.stock_counts c where c.shop_id=p_shop_id and c.validity='valid';
  return coalesce(result,'[]'::jsonb);
end;
$function$;

-- Confirmed CLOSED is a separate, server-confirmed post-window authority. A
-- missing count does not hide the canonical closed inventory snapshot.
create or replace function public.worker_sync_snapshot_v3(
  p_shop_id uuid,
  p_relevant_session_ids uuid[] default '{}',
  p_relevant_operation_ids uuid[] default '{}',
  p_relevant_product_ids uuid[] default '{}'
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare actor uuid; actor_role public.shop_role; base jsonb; blind record; blind_found boolean;
  stock_visibility jsonb; identity_rows jsonb; session_row public.shop_sessions;
  current_generation bigint; latest_attempt integer; has_unknown_order boolean;
begin
  actor:=private.require_stock_reader(p_shop_id);
  select m.role into actor_role from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  select b.* into blind from private.stock_count_blind_window(p_shop_id) b;
  blind_found:=found;
  base:=private.worker_sync_snapshot_unmasked(p_shop_id,p_relevant_session_ids,p_relevant_operation_ids,p_relevant_product_ids);
  if blind_found and actor_role='worker' then
    select coalesce(jsonb_agg(jsonb_build_object('productId',p.id,'name',p.name,'unitCode',p.unit_code,
      'unitMaxDecimals',u.max_decimals,'isActive',p.is_active) order by p.name,p.id),'[]'::jsonb)
      into identity_rows from public.products p join public.units u on u.code=p.unit_code where p.shop_id=p_shop_id and p.kind='physical';
    return jsonb_set(jsonb_set(base,'{inventory}',jsonb_build_object('visibility',jsonb_build_object(
      'state','closing','sessionId',blind.session_id,'visibilityGeneration',blind.visibility_generation,'postCount',null),'products',identity_rows),true),'{snapshot_version}','3'::jsonb,true);
  end if;
  select s.* into session_row from public.shop_sessions s where s.shop_id=p_shop_id and s.state<>'closed' limit 1;
  select c.visibility_generation into current_generation from public.shop_session_counters c where c.shop_id=p_shop_id;
  if session_row.id is not null then
    select h.seq into latest_attempt from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=session_row.id and h.to_state='closing' order by h.seq desc limit 1;
    stock_visibility:=jsonb_build_object('sessionId',session_row.id,'state',session_row.state,'visibilityGeneration',current_generation,
      'postCount',case when latest_attempt is not null then (select jsonb_build_object('countId',c.id,'closingAttemptSeq',c.closing_attempt_seq,'visibilityGeneration',c.visibility_generation)
        from public.stock_counts c where c.shop_id=p_shop_id and c.shop_session_id=session_row.id and c.closing_attempt_seq=latest_attempt and c.validity='valid' limit 1) else null end);
  else
    select exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.session_order_basis='unknown') into has_unknown_order;
    if not has_unknown_order then select s.* into session_row from public.shop_sessions s where s.shop_id=p_shop_id order by s.session_ordinal desc limit 1; end if;
    if session_row.id is not null then
      select h.seq into latest_attempt from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=session_row.id and h.to_state='closing' order by h.seq desc limit 1;
      stock_visibility:=jsonb_build_object('sessionId',session_row.id,'state','closed','visibilityGeneration',current_generation,
        'postCount',case when latest_attempt is not null then (select jsonb_build_object('countId',c.id,'closingAttemptSeq',c.closing_attempt_seq,'visibilityGeneration',c.visibility_generation)
          from public.stock_counts c where c.shop_id=p_shop_id and c.shop_session_id=session_row.id and c.closing_attempt_seq=latest_attempt and c.validity='valid' limit 1) else null end);
    else stock_visibility:=jsonb_build_object('state','closed'); end if;
  end if;
  if actor_role='worker' and stock_visibility->>'state'='closed' and session_row.id is null then
    select coalesce(jsonb_agg(jsonb_build_object('productId',p.id,'name',p.name,'unitCode',p.unit_code,
      'unitMaxDecimals',u.max_decimals,'isActive',p.is_active) order by p.name,p.id),'[]'::jsonb)
      into identity_rows from public.products p join public.units u on u.code=p.unit_code where p.shop_id=p_shop_id and p.kind='physical';
    base:=jsonb_set(base,'{inventory}',jsonb_build_object('visibility',stock_visibility,'products',identity_rows),true);
  else base:=jsonb_set(base,'{inventory,visibility}',stock_visibility,true); end if;
  return jsonb_set(base,'{snapshot_version}','3'::jsonb,true);
end;
$function$;

revoke all on function private.stock_operation_quantity_provenance(jsonb,uuid) from public,anon,authenticated,service_role;
revoke all on function private.capture_stock_count_unresolved_ops() from public,anon,authenticated,service_role;
revoke all on function public.stock_reconciliation_decide(jsonb),public.list_stock_reconciliation(uuid),
  public.worker_sync_snapshot_v3(uuid,uuid[],uuid[],uuid[]) from public,anon,service_role;
grant execute on function public.stock_reconciliation_decide(jsonb),public.list_stock_reconciliation(uuid),
  public.worker_sync_snapshot_v3(uuid,uuid[],uuid[],uuid[]) to authenticated;

commit;
