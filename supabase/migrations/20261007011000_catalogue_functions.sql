begin;

create function private.require_catalogue_owner(target_shop_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $function$
declare actor uuid := (select auth.uid());
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  perform 1 from public.shop_memberships m where m.shop_id=target_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null for share;
  if not found then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  return actor;
end;
$function$;

create function private.require_existing_product_owner(target_shop_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $function$
declare actor uuid := (select auth.uid());
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  perform 1 from public.shop_memberships m
    where m.shop_id=target_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null for share;
  if found then return actor; end if;
  if exists(select 1 from public.shop_memberships m where m.shop_id=target_shop_id and m.user_id=actor) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  raise exception 'product_not_found' using errcode='P0002';
end;
$function$;

create function public.create_product(
  p_product_id uuid,p_shop_id uuid,p_name text,p_kind public.product_kind,
  p_unit_code text,p_pricing_mode public.pricing_mode,p_price_id uuid,p_price_cents bigint
) returns public.products
language plpgsql security definer set search_path = '' as $function$
declare actor uuid; result public.products; existing public.products;
begin
  actor := private.require_catalogue_owner(p_shop_id);
  if (p_pricing_mode='fixed' and (p_price_id is null or p_price_cents is null))
    or (p_pricing_mode='entered_at_sale' and (p_price_id is not null or p_price_cents is not null)) then
    raise exception 'invalid_pricing_arguments' using errcode='P0001';
  end if;
  if (p_kind='physical' and p_pricing_mode<>'fixed') or (p_kind='digital_service' and p_unit_code<>'each') then
    raise exception 'invalid_product_rules' using errcode='P0001';
  end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 120 then
    raise exception 'invalid_product_name' using errcode='P0001';
  end if;
  select p.* into existing from public.products p where p.id=p_product_id;
  if found then
    if existing.shop_id=p_shop_id and existing.name=regexp_replace(btrim(p_name),'[[:space:]]+',' ','g')
       and existing.kind=p_kind and existing.unit_code=p_unit_code and existing.pricing_mode=p_pricing_mode
       and ((p_pricing_mode='entered_at_sale' and not exists(select 1 from public.product_prices pp where pp.product_id=p_product_id))
         or exists(select 1 from public.product_prices pp where pp.id=p_price_id and pp.product_id=p_product_id and pp.shop_id=p_shop_id and pp.price_cents=p_price_cents)) then
      return existing;
    end if;
    raise exception 'product_id_conflict' using errcode='P0001';
  end if;
  if p_price_cents is not null and p_price_cents<=0 then raise exception 'invalid_price' using errcode='P0001'; end if;
  perform set_config('avyl.catalogue_write','trusted',true);
  begin
    insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by)
      values(p_product_id,p_shop_id,p_name,p_kind,p_unit_code,p_pricing_mode,actor,actor) returning * into result;
  exception when unique_violation then
    raise exception 'product_conflict' using errcode='P0001';
  end;
  if p_pricing_mode='fixed' then
    begin
      insert into public.product_prices(id,product_id,shop_id,price_cents,effective_from,created_by)
        values(p_price_id,p_product_id,p_shop_id,p_price_cents,clock_timestamp(),actor);
    exception when unique_violation then
      raise exception 'price_id_conflict' using errcode='P0001';
    end;
  end if;
  perform set_config('avyl.catalogue_write','untrusted',true);
  return result;
end;
$function$;

create function public.rename_product(p_product_id uuid,p_name text)
returns public.products language plpgsql security definer set search_path = '' as $function$
declare row_value public.products; actor uuid;
begin
  select p.* into row_value from public.products p where p.id=p_product_id;
  if not found then raise exception 'product_not_found' using errcode='P0002'; end if;
  actor := private.require_existing_product_owner(row_value.shop_id);
  if p_name is null or length(btrim(p_name)) not between 1 and 120 then
    raise exception 'invalid_product_name' using errcode='P0001';
  end if;
  perform 1 from public.products p where p.id=p_product_id for update;
  perform set_config('avyl.catalogue_write','trusted',true);
  begin
    update public.products set name=p_name,updated_at=clock_timestamp(),updated_by=actor where id=p_product_id returning * into row_value;
  exception when unique_violation then
    raise exception 'product_name_conflict' using errcode='P0001';
  end;
  perform set_config('avyl.catalogue_write','untrusted',true);
  return row_value;
end;
$function$;

create function public.set_product_active(p_product_id uuid,p_is_active boolean)
returns public.products language plpgsql security definer set search_path = '' as $function$
declare row_value public.products; actor uuid;
begin
  select p.* into row_value from public.products p where p.id=p_product_id;
  if not found then raise exception 'product_not_found' using errcode='P0002'; end if;
  actor := private.require_existing_product_owner(row_value.shop_id);
  perform 1 from public.products p where p.id=p_product_id for update;
  perform set_config('avyl.catalogue_write','trusted',true);
  update public.products set is_active=p_is_active,updated_at=clock_timestamp(),updated_by=actor where id=p_product_id returning * into row_value;
  perform set_config('avyl.catalogue_write','untrusted',true);
  return row_value;
end;
$function$;

create function public.set_product_price(p_price_id uuid,p_product_id uuid,p_price_cents bigint)
returns public.product_prices language plpgsql security definer set search_path = '' as $function$
declare row_value public.products; old_price public.product_prices; result public.product_prices; actor uuid; transition_time timestamptz;
begin
  select p.* into row_value from public.products p where p.id=p_product_id;
  if not found then raise exception 'product_not_found' using errcode='P0002'; end if;
  actor := private.require_existing_product_owner(row_value.shop_id);
  select p.* into row_value from public.products p where p.id=p_product_id for update;
  if not found then raise exception 'product_not_found' using errcode='P0002'; end if;
  if row_value.pricing_mode<>'fixed' then raise exception 'fixed_pricing_required' using errcode='P0001'; end if;
  if p_price_cents<=0 then raise exception 'invalid_price' using errcode='P0001'; end if;
  select pp.* into result from public.product_prices pp where pp.id=p_price_id;
  if found then
    if result.product_id=p_product_id and result.shop_id=row_value.shop_id and result.price_cents=p_price_cents then return result; end if;
    raise exception 'price_id_conflict' using errcode='P0001';
  end if;
  select pp.* into old_price from public.product_prices pp where pp.product_id=p_product_id and pp.superseded_at is null for update;
  if not found then raise exception 'current_price_missing' using errcode='23514'; end if;
  if old_price.price_cents=p_price_cents then raise exception 'price_unchanged' using errcode='P0001'; end if;
  transition_time := clock_timestamp();
  perform set_config('avyl.catalogue_write','trusted',true);
  update public.product_prices set superseded_at=transition_time where id=old_price.id;
  begin
    insert into public.product_prices(id,product_id,shop_id,price_cents,effective_from,created_by)
      values(p_price_id,p_product_id,row_value.shop_id,p_price_cents,transition_time,actor) returning * into result;
  exception when unique_violation then
    raise exception 'price_id_conflict' using errcode='P0001';
  end;
  perform set_config('avyl.catalogue_write','untrusted',true);
  return result;
end;
$function$;

revoke all on function private.require_catalogue_owner(uuid),private.require_existing_product_owner(uuid) from public,anon,authenticated;
revoke all on function public.create_product(uuid,uuid,text,public.product_kind,text,public.pricing_mode,uuid,bigint),public.rename_product(uuid,text),public.set_product_active(uuid,boolean),public.set_product_price(uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function public.create_product(uuid,uuid,text,public.product_kind,text,public.pricing_mode,uuid,bigint),public.rename_product(uuid,text),public.set_product_active(uuid,boolean),public.set_product_price(uuid,uuid,bigint) to authenticated;

commit;
