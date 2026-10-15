begin;

-- Count evaluation is total over the physical catalogue.  This deferred assertion
-- permits the count submit transaction to write its header and all evaluations,
-- then checks the committed shape as one unit.
create function private.assert_stock_count_scope_total(target_shop uuid, target_count uuid)
returns void language plpgsql security definer set search_path = '' as $function$
declare expected_count bigint; evaluated_count bigint; duplicate_count bigint;
begin
  select count(*) into expected_count from public.products p
    where p.shop_id=target_shop and p.kind='physical';
  select count(*) into evaluated_count from (
    select l.product_id from public.stock_count_lines l where l.shop_id=target_shop and l.count_id=target_count
    union all
    select x.product_id from public.stock_count_scope_exclusions x where x.shop_id=target_shop and x.count_id=target_count
  ) q;
  select count(*) into duplicate_count from (
    select q.product_id from (
      select l.product_id from public.stock_count_lines l where l.shop_id=target_shop and l.count_id=target_count
      union all
      select x.product_id from public.stock_count_scope_exclusions x where x.shop_id=target_shop and x.count_id=target_count
    ) q group by q.product_id having count(*)<>1
  ) d;
  if expected_count<>evaluated_count or duplicate_count<>0 or exists(
    select 1 from public.products p where p.shop_id=target_shop and p.kind='physical'
      and not exists(select 1 from public.stock_count_lines l where l.shop_id=target_shop and l.count_id=target_count and l.product_id=p.id)
      and not exists(select 1 from public.stock_count_scope_exclusions x where x.shop_id=target_shop and x.count_id=target_count and x.product_id=p.id)
  ) then raise exception 'stock_count_scope_not_total' using errcode='23514'; end if;
end;
$function$;

create function private.check_stock_count_scope_total()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_table_name='stock_counts' then perform private.assert_stock_count_scope_total(new.shop_id,new.id);
  else perform private.assert_stock_count_scope_total(new.shop_id,new.count_id); end if;
  return null;
end;
$function$;
create constraint trigger stock_count_scope_total_header_check
  after insert on public.stock_counts deferrable initially deferred for each row
  execute function private.check_stock_count_scope_total();
create constraint trigger stock_count_scope_total_line_check
  after insert on public.stock_count_lines deferrable initially deferred for each row
  execute function private.check_stock_count_scope_total();
create constraint trigger stock_count_scope_total_exclusion_check
  after insert on public.stock_count_scope_exclusions deferrable initially deferred for each row
  execute function private.check_stock_count_scope_total();

-- Immutable safe association for unresolved offline physical Sales known at the
-- time of count.  The late-arrival view derives the same relationship from the
-- immutable operation facts and never returns the raw payload.
create table public.stock_count_line_unresolved_ops (
  shop_id uuid not null,
  count_id uuid not null,
  count_line_product_id uuid not null,
  operation_id uuid not null,
  operation_type text not null,
  payload_semantic_hash bytea not null check(octet_length(payload_semantic_hash)=32),
  product_id uuid not null,
  derived_physical_quantity numeric(14,3) not null check(derived_physical_quantity>0),
  original_session_id uuid not null,
  observed_state text not null check(observed_state in ('needs_attention','awaiting_dependencies','rejected')),
  observed_result_code text not null,
  primary key(shop_id,count_id,count_line_product_id,operation_id),
  foreign key(shop_id,count_id,count_line_product_id) references public.stock_count_lines(shop_id,count_id,product_id) on delete restrict,
  foreign key(shop_id,operation_id) references public.operations(shop_id,operation_id) on delete restrict,
  foreign key(product_id,shop_id) references public.products(id,shop_id) on delete restrict,
  foreign key(original_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict
);
alter table public.stock_count_line_unresolved_ops enable row level security;
revoke all on public.stock_count_line_unresolved_ops from public,anon,authenticated,service_role;
create trigger stock_count_line_unresolved_ops_immutable before insert or update or delete
  on public.stock_count_line_unresolved_ops for each row execute function private.guard_stock_count_evidence();
create trigger stock_count_line_unresolved_ops_no_truncate before truncate
  on public.stock_count_line_unresolved_ops for each statement execute function private.reject_stock_count_truncate();

create function private.capture_stock_count_unresolved_ops()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare count_row public.stock_counts; op record; qty numeric;
begin
  select c.* into count_row from public.stock_counts c where c.shop_id=new.shop_id and c.id=new.count_id;
  for op in
    select o.operation_id,o.operation_type,o.semantic_hash,o.shop_session_id,o.state,o.result_code,
      pl.payload->'lines' as payload_lines
    from public.operations o
    join public.operation_payloads pl on pl.shop_id=o.shop_id and pl.operation_id=o.operation_id
    join public.shop_sessions os on os.id=o.shop_session_id and os.shop_id=o.shop_id
    join public.shop_sessions cs on cs.id=count_row.shop_session_id and cs.shop_id=count_row.shop_id
    where o.shop_id=new.shop_id and o.operation_type='sale.create'
      and o.state in ('needs_attention','awaiting_dependencies','rejected')
      and (os.session_ordinal is null or cs.session_ordinal is null or os.session_ordinal<=cs.session_ordinal)
      and exists(select 1 from jsonb_array_elements(pl.payload->'lines') l(value)
        where l.value->>'productId'=new.product_id::text and coalesce(l.value->>'productKind','physical')='physical')
  loop
    select sum((l.value->>'quantityThousandths')::numeric)/1000 into qty
      from jsonb_array_elements(op.payload_lines) l(value)
      where l.value->>'productId'=new.product_id::text and coalesce(l.value->>'productKind','physical')='physical';
    if qty is null or qty<=0 then
      raise exception 'unresolved_operation_provenance_unparseable' using errcode='23514';
    end if;
    insert into public.stock_count_line_unresolved_ops(shop_id,count_id,count_line_product_id,operation_id,
      operation_type,payload_semantic_hash,product_id,derived_physical_quantity,original_session_id,
      observed_state,observed_result_code)
    values(new.shop_id,new.count_id,new.product_id,op.operation_id,op.operation_type,op.semantic_hash,
      new.product_id,qty,op.shop_session_id,op.state,coalesce(op.result_code,'unknown'))
    on conflict do nothing;
  end loop;
  return new;
end;
$function$;
create trigger stock_count_line_capture_unresolved_ops after insert on public.stock_count_lines
  for each row execute function private.capture_stock_count_unresolved_ops();

create view public.stock_unresolved_physical_op_association_view
with (security_barrier=true) as
select o.shop_id,o.operation_id,o.operation_type,o.semantic_hash as payload_semantic_hash,
  p.id as product_id,(l.value->>'quantityThousandths')::numeric/1000 as derived_physical_quantity,
  o.shop_session_id as original_session_id,o.state as current_state,o.result_code as current_result_code,
  c.id as count_id,cl.product_id as count_line_product_id,cl.difference,
  exists(select 1 from public.stock_reconciliation_decision_lines dl
    join public.stock_reconciliation_decisions d on d.shop_id=dl.shop_id and d.id=dl.decision_id
    where dl.shop_id=c.shop_id and dl.count_id=c.id and dl.product_id=p.id
      and dl.decision='approve' and dl.approved_delta<>0) as represented_by_count_adjustment,
  os.session_ordinal as operation_session_ordinal,cs.session_ordinal as count_session_ordinal,
  (os.session_ordinal is null or cs.session_ordinal is null) as session_order_unknown
from public.operations o
join public.operation_payloads pl on pl.shop_id=o.shop_id and pl.operation_id=o.operation_id
join public.shop_sessions os on os.id=o.shop_session_id and os.shop_id=o.shop_id
join public.stock_counts c on c.shop_id=o.shop_id
join public.shop_sessions cs on cs.id=c.shop_session_id and cs.shop_id=c.shop_id
join public.stock_count_lines cl on cl.shop_id=c.shop_id and cl.count_id=c.id
join lateral jsonb_array_elements(pl.payload->'lines') l(value) on true
join public.products p on p.id=(l.value->>'productId')::uuid and p.shop_id=o.shop_id and p.kind='physical'
where o.operation_type='sale.create' and o.state in ('needs_attention','awaiting_dependencies','rejected')
  and (os.session_ordinal is null or cs.session_ordinal is null or os.session_ordinal<=cs.session_ordinal)
  and p.id=cl.product_id;
revoke all on public.stock_unresolved_physical_op_association_view from public,anon,authenticated,service_role;

create or replace function private.guard_inventory_movement()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare expected text; op_type text;
begin
  if tg_op<>'INSERT' then raise exception 'inventory movements are immutable' using errcode='23514'; end if;
  expected:=new.shop_id::text||':'||new.operation_id::text;
  if current_setting('avyl.operation_claim',true) is distinct from expected or current_setting('avyl.operation_execute',true) is distinct from expected
     or current_setting('avyl.inventory_write',true) is distinct from expected then raise exception 'inventory movement requires trusted typed execution' using errcode='42501'; end if;
  select o.operation_type into op_type from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id;
  if not ((new.movement_type='sale' and op_type='sale.create') or
    (new.movement_type='receipt' and op_type in ('purchase.receive','purchase.record_emergency')) or
    (new.movement_type in ('conversion_input','conversion_output') and op_type='inventory.convert') or
    (new.movement_type='write_off' and op_type='inventory.write_off') or
    (new.movement_type='opening_balance' and op_type='inventory.opening_balance') or
    (new.movement_type='count_adjustment' and op_type='stock.reconciliation_decide')) then
    raise exception 'movement operation type mismatch' using errcode='23514';
  end if;
  return new;
end;
$function$;

create function public.stock_reconciliation_decide(p_envelope jsonb)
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
  select c.* into count_row from public.stock_counts c where c.shop_id=op.shop_id and c.id=(payload->>'countId')::uuid;
  if not found or count_row.shop_session_id<>op.shop_session_id then
    return private.finish_operation(op.shop_id,op.operation_id,'rejected','count_invalidated');
  end if;
  select s.* into session_row from public.shop_sessions s where s.id=count_row.shop_session_id and s.shop_id=op.shop_id for update;
  if not found or session_row.state not in ('closing','closed') then
    return private.finish_operation(op.shop_id,op.operation_id,'rejected','session_not_closing');
  end if;
  if exists(select 1 from public.shop_session_state_history h where h.session_id=count_row.shop_session_id
    and h.shop_id=op.shop_id and h.seq>count_row.closing_attempt_seq and h.to_state='active') then
    return private.finish_operation(op.shop_id,op.operation_id,'rejected','count_invalidated');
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

-- Public operation results remain actor scoped; this reader reveals count facts
-- only after checking the committed count and the current attempt/generation.
create function public.get_stock_count_result(p_shop_id uuid,p_count_id uuid)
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
  select coalesce(jsonb_agg(jsonb_build_object('productId',l.product_id,'unitCode',l.unit_code,
    'expectedThousandths',(l.expected_quantity*1000)::bigint::text,
    'countedThousandths',(l.counted_quantity*1000)::bigint::text,
    'differenceThousandths',(l.difference*1000)::bigint::text) order by l.product_id),'[]'::jsonb)
    into rows from public.stock_count_lines l where l.shop_id=p_shop_id and l.count_id=c.id;
  return jsonb_build_object('visibility','revealed_post_window','countId',c.id,'sessionId',c.shop_session_id,
    'closingAttemptSeq',c.closing_attempt_seq,'visibilityGeneration',c.visibility_generation,'lines',rows);
end;
$function$;

create function public.get_stock_count_submit_status(p_shop_id uuid,p_operation_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); actor_role public.shop_role; op public.operations; count_id uuid;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.role into actor_role from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  if not found or actor_role<>'worker' then raise exception 'not_authorized' using errcode='42501'; end if;
  select o.* into op from public.operations o where o.shop_id=p_shop_id and o.operation_id=p_operation_id
    and o.actor_user_id=actor and o.operation_type='stock.count_submit';
  if not found then return jsonb_build_object('state','unknown'); end if;
  select c.id into count_id from public.stock_counts c where c.shop_id=p_shop_id and c.operation_id=p_operation_id;
  if op.state in ('claimed','awaiting_dependencies') then
    return jsonb_build_object('state','pending');
  end if;
  return jsonb_build_object('state',op.state,'code',op.result_code,'countId',count_id);
end;
$function$;

create function public.activate_stock_count_regime(p_shop_id uuid,p_activated_by uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare session_row public.shop_sessions; boundary_seq integer;
begin
  if coalesce((select auth.role()),'')<>'service_role' then raise exception 'not_authorized' using errcode='42501'; end if;
  perform 1 from public.shops s where s.id=p_shop_id for no key update;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  if exists(select 1 from public.stock_count_regime_activations a where a.shop_id=p_shop_id) then
    return jsonb_build_object('activated',true,'replayed',true);
  end if;
  if not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=p_activated_by and m.role='owner' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  select s.* into session_row from public.shop_sessions s where s.shop_id=p_shop_id and s.state<>'closed' for update;
  if found then select h.seq into boundary_seq from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=session_row.id order by h.seq desc limit 1; end if;
  perform set_config('avyl.stock_count_write','trusted',true);
  insert into public.stock_count_regime_activations(shop_id,boundary_session_id,boundary_history_seq,activated_by)
    values(p_shop_id,session_row.id,boundary_seq,p_activated_by);
  return jsonb_build_object('activated',true,'replayed',false);
end;
$function$;

revoke all on function private.assert_stock_count_scope_total(uuid,uuid),private.check_stock_count_scope_total(),
  private.capture_stock_count_unresolved_ops() from public,anon,authenticated,service_role;
revoke all on function public.stock_reconciliation_decide(jsonb),public.get_stock_count_result(uuid,uuid),
  public.get_stock_count_submit_status(uuid,uuid),
  public.activate_stock_count_regime(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.stock_reconciliation_decide(jsonb),public.get_stock_count_result(uuid,uuid),
  public.get_stock_count_submit_status(uuid,uuid) to authenticated;
grant execute on function public.activate_stock_count_regime(uuid,uuid) to service_role;

commit;
