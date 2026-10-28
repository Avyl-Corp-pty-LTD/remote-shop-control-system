begin;

-- Fail closed when the private online scope is absent. SQL NULL semantics must
-- not make the legacy registration boundary permissive for Workers.
create or replace function public.register_customer(
  p_shop_id uuid,p_customer_id uuid,p_name text,p_surname text,p_phone text,
  p_id_number text,p_identity_inspected boolean
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); actor_role public.shop_role; worker_scope text;
begin
  if actor is null or p_shop_id is null or p_customer_id is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  select m.role into actor_role from public.shop_memberships m where m.shop_id=p_shop_id
    and m.user_id=actor and m.revoked_at is null for share;
  worker_scope:=current_setting('avyl.worker_customer_registration',true);
  if actor_role is distinct from 'owner' and
      (actor_role is distinct from 'worker' or
       worker_scope is distinct from p_shop_id::text||':'||p_customer_id::text) then
    return jsonb_build_object('ok',false,'code','not_authorized');
  end if;
  return private.register_customer_core(p_shop_id,p_customer_id,p_name,p_surname,p_phone,p_id_number,p_identity_inspected,actor);
end
$function$;

-- Mixed physical/digital lines can use existing canonical sale and inventory
-- contracts only through this online RPC. The Worker workflow remains digital-only.
create or replace function private.digital_sale_rejection(target_shop uuid,target_operation uuid,target_total numeric,target_lines jsonb)
returns text language plpgsql volatile security definer set search_path=''
as $function$
declare policy public.digital_sale_policies; digital_total numeric;
begin
  if not exists(select 1 from jsonb_array_elements(target_lines) x(value) where x.value->>'product_kind'='digital_service') then
    return null;
  end if;
  if current_setting('avyl.digital_sale_submit',true) is distinct from target_shop::text||':'||target_operation::text then
    return 'digital_sale_online_only';
  end if;
  select p.* into policy from public.digital_sale_policies p where p.shop_id=target_shop for share;
  if not found or not policy.enabled then return 'digital_sale_disabled'; end if;
  select coalesce(sum((x.value->>'line_total_cents')::numeric),0) into digital_total
    from jsonb_array_elements(target_lines) x(value) where x.value->>'product_kind'='digital_service';
  if digital_total>policy.ceiling_cents::numeric or exists(
      select 1 from jsonb_array_elements(target_lines) x(value)
      where x.value->>'product_kind'='digital_service'
        and (x.value->>'line_total_cents')::numeric>policy.ceiling_cents::numeric) then
    return 'digital_sale_ceiling_exceeded';
  end if;
  return null;
end
$function$;

create or replace function public.record_digital_sale(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare shop uuid; op_id uuid; actor uuid:=auth.uid(); member public.shop_memberships;
begin
  if actor is null or jsonb_typeof(p_envelope)<>'object' then
    return jsonb_build_object('ok',false,'code','not_authorized');
  end if;
  begin
    shop:=(p_envelope->>'shopId')::uuid;
    op_id:=(p_envelope->>'operationId')::uuid;
  exception when others then return jsonb_build_object('ok',false,'code','invalid_envelope'); end;
  select m.* into member from public.shop_memberships m where m.shop_id=shop and m.user_id=actor
    and m.revoked_at is null order by m.created_at,m.id limit 1 for share;
  if not found or member.role not in ('owner'::public.shop_role,'worker'::public.shop_role) then
    return jsonb_build_object('ok',false,'code','not_authorized');
  end if;
  if jsonb_typeof(p_envelope#>'{payload,lines}')<>'array' or jsonb_array_length(p_envelope#>'{payload,lines}')=0 then
    return jsonb_build_object('ok',false,'code','invalid_payload');
  end if;
  if not exists(
    select 1 from jsonb_array_elements(p_envelope#>'{payload,lines}') l(value)
      join public.products p on p.shop_id=shop and p.id=(l.value->>'productId')::uuid
    where p.kind='digital_service'
  ) then return jsonb_build_object('ok',false,'code','digital_product_unavailable'); end if;
  if exists(
    select 1 from jsonb_array_elements(p_envelope#>'{payload,lines}') l(value)
    left join public.products p on p.shop_id=shop and p.id=(l.value->>'productId')::uuid
    where p.id is null or not p.is_active
  ) then return jsonb_build_object('ok',false,'code','digital_product_unavailable'); end if;
  perform set_config('avyl.digital_sale_submit',shop::text||':'||op_id::text,true);
  return public.create_sale(p_envelope);
end
$function$;

insert into private.credit_consumer_registry(consumer_signature,classification)
values('public.record_digital_sale(jsonb)','ledger_consumer')
on conflict (consumer_signature) do nothing;
do $sprint14_digital_consumer$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  if pg_catalog.strpos(source,'"public.record_digital_sale(jsonb)":"ledger_consumer"')=0 then
    anchor:=$anchor$        "public.owner_customer_management(uuid)":"ledger_consumer"$anchor$;
    replacement:=anchor||E',\n        "public.record_digital_sale(jsonb)":"ledger_consumer"';
    if pg_catalog.strpos(source,anchor)=0 or
        pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))
          <>pg_catalog.length(anchor) then
      raise exception 'sprint14_digital_consumer_assertion_anchor_missing' using errcode='P0001';
    end if;
    source:=pg_catalog.replace(source,anchor,replacement);
    execute source;
  end if;
end
$sprint14_digital_consumer$;

select private.assert_sprint13_2a_capabilities();

commit;
