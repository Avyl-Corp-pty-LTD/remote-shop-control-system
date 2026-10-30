begin;

-- Keep the authenticated checkpoint RPC aligned with its persisted 1..1000 constraint.
create or replace function public.inventory_costing_checkpoint_attest(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare started jsonb; parsed jsonb; payload jsonb; op public.operations%rowtype; shop uuid; oid uuid; actor uuid;
  device_count integer; note text; current_session public.shop_sessions%rowtype; closed_at timestamptz;
begin
  started:=private.begin_operation(p_envelope,'inventory.costing.checkpoint_attest');
  if started->>'kind'<>'execute' then return started; end if;
  oid:=(started->>'operationId')::uuid; parsed:=private.parse_operation_envelope(p_envelope);
  shop:=(parsed->>'shop_id')::uuid; actor:=auth.uid();
  select o.* into op from public.operations o where o.shop_id=shop and o.operation_id=oid;
  perform set_config('avyl.operation_execute',shop::text||':'||oid::text,true);
  payload:=parsed->'payload';
  if op.actor_role<>'owner' or jsonb_typeof(payload)<>'object'
     or not (payload ?& array['knownDeviceCount','evidence']) or (select count(*) from jsonb_object_keys(payload))<>2
     or jsonb_typeof(payload->'knownDeviceCount')<>'number'
     or (payload->>'knownDeviceCount') !~ '^([1-9][0-9]{0,2}|1000)$'
     or jsonb_typeof(payload->'evidence')<>'string' or length(btrim(payload->>'evidence')) not between 1 and 500 then
    return private.finish_operation(shop,oid,'rejected','invalid_payload');
  end if;
  device_count:=(payload->>'knownDeviceCount')::integer; note:=btrim(payload->>'evidence');
  select s.* into current_session from public.shop_sessions s where s.shop_id=shop and s.id=op.shop_session_id for key share;
  if not found or current_session.state<>'active' then return private.finish_operation(shop,oid,'needs_attention','session_not_active'); end if;
  select max(s.closed_at) into closed_at from public.shop_sessions s where s.shop_id=shop and s.state='closed';
  if closed_at is null or current_session.opened_at<=closed_at
     or exists(select 1 from public.shop_sessions s where s.shop_id=shop and s.id<>current_session.id and s.state in ('active','closing'))
     or exists(select 1 from public.operations o where o.shop_id=shop and o.operation_id<>oid and o.state in ('claimed','awaiting_dependencies'))
     or exists(select 1 from public.stock_counts c join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id
       where c.shop_id=shop and c.validity='valid' and l.difference<>0 and not exists(
         select 1 from public.stock_reconciliation_decision_lines d where d.shop_id=c.shop_id and d.count_id=c.id and d.product_id=l.product_id)) then
    return private.finish_operation(shop,oid,'needs_attention','operational_checkpoint_incomplete');
  end if;
  insert into private.inventory_costing_checkpoint_attestations(shop_id,operation_id,shop_session_id,actor_user_id,known_device_count,evidence)
  values(shop,oid,op.shop_session_id,actor,device_count,note)
  on conflict(shop_id,operation_id) do nothing;
  if not exists(select 1 from private.inventory_costing_checkpoint_attestations a where a.shop_id=shop
    and a.operation_id=oid and a.shop_session_id=op.shop_session_id and a.actor_user_id=actor) then
    return private.finish_operation(shop,oid,'rejected','checkpoint_attestation_conflict');
  end if;
  return private.finish_operation(shop,oid,'accepted','checkpoint_attested');
end;
$function$;
revoke all on function public.inventory_costing_checkpoint_attest(jsonb) from public,anon;
grant execute on function public.inventory_costing_checkpoint_attest(jsonb) to authenticated;

commit;
