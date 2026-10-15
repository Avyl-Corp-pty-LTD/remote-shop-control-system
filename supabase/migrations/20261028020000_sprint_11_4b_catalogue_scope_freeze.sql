begin;

create or replace function public.create_product(
  p_product_id uuid,p_shop_id uuid,p_name text,p_kind public.product_kind,
  p_unit_code text,p_pricing_mode public.pricing_mode,p_price_id uuid,p_price_cents bigint
) returns public.products language plpgsql security definer set search_path = '' as $function$
declare actor uuid; result public.products; existing public.products;
begin
  actor:=private.require_catalogue_owner(p_shop_id);
  perform 1 from public.shops s where s.id=p_shop_id for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  if (p_pricing_mode='fixed' and (p_price_id is null or p_price_cents is null))
    or (p_pricing_mode in ('entered_at_sale','not_for_sale') and (p_price_id is not null or p_price_cents is not null)) then
    raise exception 'invalid_pricing_arguments' using errcode='P0001';
  end if;
  if not ((p_kind='physical' and p_pricing_mode in ('fixed','not_for_sale'))
       or (p_kind='digital_service' and p_unit_code='each' and p_pricing_mode in ('fixed','entered_at_sale'))) then
    raise exception 'invalid_product_rules' using errcode='P0001';
  end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 120 then raise exception 'invalid_product_name' using errcode='P0001'; end if;
  select p.* into existing from public.products p where p.id=p_product_id;
  if found then
    if existing.shop_id=p_shop_id and existing.name=regexp_replace(btrim(p_name),'[[:space:]]+',' ','g')
       and existing.kind=p_kind and existing.unit_code=p_unit_code and existing.pricing_mode=p_pricing_mode
       and ((p_pricing_mode in ('entered_at_sale','not_for_sale') and not exists(select 1 from public.product_prices pp where pp.product_id=p_product_id))
         or exists(select 1 from public.product_prices pp where pp.id=p_price_id and pp.product_id=p_product_id and pp.shop_id=p_shop_id and pp.price_cents=p_price_cents)) then
      return existing;
    end if;
    raise exception 'product_id_conflict' using errcode='P0001';
  end if;
  if p_kind='physical' and exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.state='closing') then
    raise exception 'catalogue_scope_frozen' using errcode='P0001';
  end if;
  if p_price_cents is not null and p_price_cents<=0 then raise exception 'invalid_price' using errcode='P0001'; end if;
  perform set_config('avyl.catalogue_write','trusted',true);
  begin
    insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by)
      values(p_product_id,p_shop_id,p_name,p_kind,p_unit_code,p_pricing_mode,actor,actor) returning * into result;
  exception when unique_violation then raise exception 'product_conflict' using errcode='P0001'; end;
  if p_pricing_mode='fixed' then
    begin
      insert into public.product_prices(id,product_id,shop_id,price_cents,effective_from,created_by)
        values(p_price_id,p_product_id,p_shop_id,p_price_cents,clock_timestamp(),actor);
    exception when unique_violation then raise exception 'price_id_conflict' using errcode='P0001'; end;
  end if;
  perform set_config('avyl.catalogue_write','untrusted',true);
  return result;
end;
$function$;

create or replace function public.set_product_active(p_product_id uuid,p_is_active boolean)
returns public.products language plpgsql security definer set search_path = '' as $function$
declare row_value public.products; actor uuid;
begin
  select p.* into row_value from public.products p where p.id=p_product_id;
  if not found then raise exception 'product_not_found' using errcode='P0002'; end if;
  actor:=private.require_existing_product_owner(row_value.shop_id);
  perform 1 from public.shops s where s.id=row_value.shop_id for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  if row_value.is_active is not distinct from p_is_active then return row_value; end if;
  if row_value.kind='physical' and exists(select 1 from public.shop_sessions s where s.shop_id=row_value.shop_id and s.state='closing') then
    raise exception 'catalogue_scope_frozen' using errcode='P0001';
  end if;
  select p.* into row_value from public.products p where p.id=p_product_id for update;
  if not found then raise exception 'product_not_found' using errcode='P0002'; end if;
  perform set_config('avyl.catalogue_write','trusted',true);
  update public.products set is_active=p_is_active,updated_at=clock_timestamp(),updated_by=actor where id=p_product_id returning * into row_value;
  perform set_config('avyl.catalogue_write','untrusted',true);
  return row_value;
end;
$function$;

commit;
