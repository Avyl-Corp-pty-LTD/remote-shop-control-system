begin;

create type public.product_kind as enum ('physical', 'digital_service');
create type public.pricing_mode as enum ('fixed', 'entered_at_sale');

create table public.units (
  code text primary key,
  name text not null,
  max_decimals smallint not null check (max_decimals between 0 and 3)
);
insert into public.units(code,name,max_decimals) values
  ('each','Each',0),('litre','Litre',3),('pack','Pack',0),('tray','Tray',0),('bag','Bag',0);

create table public.products (
  id uuid primary key,
  shop_id uuid not null references public.shops(id) on delete restrict,
  name text not null check (length(btrim(name)) between 1 and 120),
  kind public.product_kind not null,
  unit_code text not null references public.units(code) on update restrict on delete restrict,
  pricing_mode public.pricing_mode not null,
  is_active boolean not null default true,
  created_at timestamptz not null default clock_timestamp(),
  created_by uuid not null references auth.users(id) on delete restrict,
  updated_at timestamptz not null default clock_timestamp(),
  updated_by uuid not null references auth.users(id) on delete restrict,
  constraint products_id_shop_unique unique(id,shop_id),
  constraint products_id_kind_unique unique(id,kind),
  constraint products_kind_unit_mode_check check (
    (kind='physical' and pricing_mode='fixed') or
    (kind='digital_service' and unit_code='each')
  )
);
create unique index products_shop_normalized_name_uidx
  on public.products(shop_id, lower(normalize(regexp_replace(btrim(name), '[[:space:]]+', ' ', 'g'), NFC)));
create index products_shop_active_name_idx on public.products(shop_id,is_active,name);

create table public.product_prices (
  id uuid primary key,
  product_id uuid not null,
  shop_id uuid not null,
  price_cents bigint not null check (price_cents > 0),
  effective_from timestamptz not null default clock_timestamp(),
  superseded_at timestamptz,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  constraint product_prices_product_shop_fkey foreign key(product_id,shop_id)
    references public.products(id,shop_id) on delete restrict,
  constraint product_prices_id_product_shop_unique unique(id,product_id,shop_id),
  constraint product_prices_ordering_unique unique(product_id,effective_from,id),
  constraint product_prices_superseded_after_effective check(superseded_at is null or superseded_at >= effective_from)
);
create unique index product_prices_one_current_uidx on public.product_prices(product_id) where superseded_at is null;
create index product_prices_history_idx on public.product_prices(product_id,effective_from desc,id desc);

create function private.guard_product_mutation()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_op='DELETE' then raise exception 'products cannot be deleted' using errcode='23514'; end if;
  if tg_op='INSERT' then
    if current_setting('avyl.catalogue_write',true) is distinct from 'trusted' then raise exception 'product creation requires trusted command' using errcode='42501'; end if;
    if new.created_by is distinct from (select auth.uid()) or new.updated_by is distinct from (select auth.uid()) then raise exception 'product actor must be authenticated actor' using errcode='42501'; end if;
    new.name := regexp_replace(btrim(new.name),'[[:space:]]+',' ','g');
    return new;
  end if;
  if current_setting('avyl.catalogue_write',true) is distinct from 'trusted'
    or new.id is distinct from old.id or new.shop_id is distinct from old.shop_id
    or new.kind is distinct from old.kind or new.unit_code is distinct from old.unit_code
    or new.pricing_mode is distinct from old.pricing_mode or new.created_at is distinct from old.created_at
    or new.created_by is distinct from old.created_by or new.updated_at <= old.updated_at
    or new.updated_by is distinct from (select auth.uid()) then
    raise exception 'product mutation is not an allowed trusted metadata change' using errcode='23514';
  end if;
  new.name := regexp_replace(btrim(new.name),'[[:space:]]+',' ','g');
  return new;
end;
$function$;
create trigger products_guard before insert or update or delete on public.products for each row execute function private.guard_product_mutation();

create function private.guard_product_price_mutation()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_op='DELETE' then raise exception 'product price history cannot be deleted' using errcode='23514'; end if;
  if tg_op='INSERT' then
    if current_setting('avyl.catalogue_write',true) is distinct from 'trusted'
      or new.created_by is distinct from (select auth.uid()) then raise exception 'price creation requires trusted actor' using errcode='42501'; end if;
    return new;
  end if;
  if current_setting('avyl.catalogue_write',true) is distinct from 'trusted' then
    raise exception 'price history is append-only' using errcode='23514';
  end if;
  if new.id is distinct from old.id or new.product_id is distinct from old.product_id
    or new.shop_id is distinct from old.shop_id or new.price_cents is distinct from old.price_cents
    or new.effective_from is distinct from old.effective_from or new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at then
    raise exception 'price row identity and terms are immutable' using errcode='23514';
  end if;
  if old.superseded_at is not null or new.superseded_at is null then
    raise exception 'price supersession may occur only once' using errcode='23514';
  end if;
  return new;
end;
$function$;
create trigger product_prices_guard before insert or update or delete on public.product_prices for each row execute function private.guard_product_price_mutation();

create function private.reject_catalogue_truncate()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin raise exception 'catalogue records cannot be truncated' using errcode='23514'; end;
$function$;
create trigger products_no_truncate before truncate on public.products for each statement execute function private.reject_catalogue_truncate();
create trigger product_prices_no_truncate before truncate on public.product_prices for each statement execute function private.reject_catalogue_truncate();
create trigger units_no_truncate before truncate on public.units for each statement execute function private.reject_catalogue_truncate();

create function private.assert_product_pricing(target_product_id uuid)
returns void language plpgsql security definer set search_path = '' as $function$
declare mode_value public.pricing_mode; price_count bigint; current_count bigint;
begin
  select p.pricing_mode into mode_value from public.products p where p.id=target_product_id;
  if not found then return; end if;
  select count(*),count(*) filter(where pp.superseded_at is null) into price_count,current_count
    from public.product_prices pp where pp.product_id=target_product_id;
  if mode_value='fixed' and current_count<>1 then raise exception 'fixed products require exactly one current price' using errcode='23514'; end if;
  if mode_value='entered_at_sale' and price_count<>0 then raise exception 'entered-at-sale products cannot have price history' using errcode='23514'; end if;
end;
$function$;
create function private.check_product_pricing_constraint()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_table_name='products' then perform private.assert_product_pricing(coalesce(new.id,old.id));
  else perform private.assert_product_pricing(coalesce(new.product_id,old.product_id)); end if;
  return null;
end;
$function$;
create constraint trigger product_pricing_from_product after insert or update on public.products deferrable initially deferred for each row execute function private.check_product_pricing_constraint();
create constraint trigger product_pricing_from_price after insert or update or delete on public.product_prices deferrable initially deferred for each row execute function private.check_product_pricing_constraint();

alter table public.products enable row level security;
alter table public.product_prices enable row level security;
alter table public.units enable row level security;
revoke all on table public.products,public.product_prices,public.units from public,anon,authenticated;
revoke all on function private.guard_product_mutation(),private.guard_product_price_mutation(),private.reject_catalogue_truncate(),private.assert_product_pricing(uuid),private.check_product_pricing_constraint() from public,anon,authenticated;
grant all on table public.products,public.product_prices to service_role;
grant select on table public.units to authenticated;
grant usage on type public.product_kind,public.pricing_mode to authenticated;

commit;
