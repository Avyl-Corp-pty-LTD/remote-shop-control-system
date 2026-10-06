begin;

-- Sprint 6's only registry mutation: widen the supported maximum monotonically.
create or replace function private.guard_operation_type_registry()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if tg_op = 'DELETE' then
    raise exception 'operation type registry is append-only' using errcode='23514';
  end if;
  if new.code is distinct from old.code
     or new.min_payload_version is distinct from old.min_payload_version
     or new.max_payload_version <= old.max_payload_version then
    raise exception 'only monotonic maximum payload version widening is allowed' using errcode='23514';
  end if;
  return new;
end;
$function$;

alter table public.operations
  add constraint operations_sale_relationship_unique
  unique (shop_id, operation_id, shop_session_id, actor_user_id);
alter table public.products
  add constraint products_sale_snapshot_unique
  unique (id, shop_id, kind, unit_code, pricing_mode);
alter table public.product_prices
  add constraint product_prices_sale_provenance_unique
  unique (id, product_id, shop_id, price_cents);

create table public.sales (
  id uuid not null,
  shop_id uuid not null references public.shops(id) on delete restrict,
  operation_id uuid not null,
  shop_session_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  total_cents bigint not null check (total_cents > 0),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (shop_id, id),
  constraint sales_shop_operation_unique unique (shop_id, operation_id),
  constraint sales_operation_fkey foreign key (shop_id, operation_id, shop_session_id, actor_user_id)
    references public.operations(shop_id, operation_id, shop_session_id, actor_user_id) on delete restrict,
  constraint sales_session_fkey foreign key (shop_session_id, shop_id)
    references public.shop_sessions(id, shop_id) on delete restrict
);
create index sales_shop_recorded_idx on public.sales(shop_id, recorded_at desc);
create index sales_worker_recorded_idx on public.sales(shop_id, actor_user_id, recorded_at desc);

create table public.sale_lines (
  id uuid not null,
  shop_id uuid not null,
  sale_id uuid not null,
  line_number smallint not null check (line_number between 1 and 100),
  product_id uuid not null,
  product_name text not null check (length(btrim(product_name)) between 1 and 120),
  product_kind public.product_kind not null,
  unit_code text not null references public.units(code) on update restrict on delete restrict,
  pricing_mode public.pricing_mode not null,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_price_cents bigint not null check (unit_price_cents > 0),
  line_total_cents bigint not null check (line_total_cents > 0),
  product_price_id uuid,
  primary key (shop_id, id),
  constraint sale_lines_number_unique unique (shop_id, sale_id, line_number),
  constraint sale_lines_sale_fkey foreign key (shop_id, sale_id)
    references public.sales(shop_id, id) on delete restrict,
  constraint sale_lines_product_snapshot_fkey foreign key
    (product_id, shop_id, product_kind, unit_code, pricing_mode)
    references public.products(id, shop_id, kind, unit_code, pricing_mode) on delete restrict,
  constraint sale_lines_price_provenance_fkey foreign key
    (product_price_id, product_id, shop_id, unit_price_cents)
    references public.product_prices(id, product_id, shop_id, price_cents) on delete restrict,
  constraint sale_lines_pricing_reference_check check (
    (pricing_mode = 'fixed' and product_price_id is not null)
    or (pricing_mode = 'entered_at_sale' and product_price_id is null and quantity = 1)
  ),
  constraint sale_lines_exact_amount_check check (
    line_total_cents::numeric = floor((quantity * 1000 * unit_price_cents + 500) / 1000)
  )
);
create index sale_lines_sale_order_idx on public.sale_lines(shop_id, sale_id, line_number);
create index sale_lines_product_recent_idx on public.sale_lines(shop_id, product_id);

create function private.guard_sale_mutation()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare expected text;
begin
  if tg_op <> 'INSERT' then raise exception 'sales are immutable' using errcode='23514'; end if;
  expected := new.shop_id::text || ':' || new.operation_id::text;
  if current_setting('avyl.operation_claim', true) is distinct from expected
     or current_setting('avyl.operation_execute', true) is distinct from expected
     or current_setting('avyl.sale_write', true) is distinct from expected then
    raise exception 'sale insert requires its trusted sale.create execution' using errcode='42501';
  end if;
  return new;
end;
$function$;
create trigger sales_guard before insert or update or delete on public.sales
for each row execute function private.guard_sale_mutation();

create function private.guard_sale_line_mutation()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare operation_id uuid; expected text;
begin
  if tg_op <> 'INSERT' then raise exception 'sale lines are immutable' using errcode='23514'; end if;
  select s.operation_id into operation_id from public.sales s
    where s.shop_id=new.shop_id and s.id=new.sale_id;
  expected := new.shop_id::text || ':' || operation_id::text;
  if operation_id is null
     or current_setting('avyl.operation_claim', true) is distinct from expected
     or current_setting('avyl.operation_execute', true) is distinct from expected
     or current_setting('avyl.sale_write', true) is distinct from expected then
    raise exception 'sale line insert requires its trusted sale.create execution' using errcode='42501';
  end if;
  return new;
end;
$function$;
create trigger sale_lines_guard before insert or update or delete on public.sale_lines
for each row execute function private.guard_sale_line_mutation();

create function private.assert_sale_commit(target_shop_id uuid, target_sale_id uuid)
returns void language plpgsql security definer set search_path = ''
as $function$
declare sale_row public.sales; line_count bigint; minimum_line smallint; maximum_line smallint; line_sum numeric;
begin
  select s.* into sale_row from public.sales s where s.shop_id=target_shop_id and s.id=target_sale_id;
  if not found then return; end if;
  select count(*), min(l.line_number), max(l.line_number), coalesce(sum(l.line_total_cents::numeric),0)
    into line_count, minimum_line, maximum_line, line_sum
    from public.sale_lines l where l.shop_id=target_shop_id and l.sale_id=target_sale_id;
  if line_count < 1 or line_count > 100 or minimum_line <> 1 or maximum_line <> line_count then
    raise exception 'sale requires 1 to 100 contiguous lines' using errcode='23514';
  end if;
  if line_sum <> sale_row.total_cents::numeric then
    raise exception 'sale total does not equal line total sum' using errcode='23514';
  end if;
end;
$function$;
create function private.check_sale_commit()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if tg_table_name='sales' then perform private.assert_sale_commit(new.shop_id,new.id);
  else perform private.assert_sale_commit(new.shop_id,new.sale_id); end if;
  return null;
end;
$function$;
create constraint trigger sales_total_guard after insert on public.sales
deferrable initially deferred for each row execute function private.check_sale_commit();
create constraint trigger sale_lines_total_guard after insert on public.sale_lines
deferrable initially deferred for each row execute function private.check_sale_commit();

create function private.assert_operation_sale_commit(target_shop_id uuid, target_operation_id uuid)
returns void language plpgsql security definer set search_path = ''
as $function$
declare op public.operations; sale_count bigint; sale_row public.sales;
begin
  select o.* into op from public.operations o where o.shop_id=target_shop_id and o.operation_id=target_operation_id;
  if not found then return; end if;
  select count(*) into sale_count from public.sales s
    where s.shop_id=target_shop_id and s.operation_id=target_operation_id;
  if op.operation_type='sale.create' and op.state='accepted' and sale_count <> 1 then
    raise exception 'accepted sale.create must own exactly one sale' using errcode='23514';
  end if;
  if sale_count > 1 then raise exception 'operation may own only one sale' using errcode='23514'; end if;
  if sale_count = 1 then
    select s.* into sale_row from public.sales s where s.shop_id=target_shop_id and s.operation_id=target_operation_id;
    if op.operation_type <> 'sale.create' or op.state <> 'accepted'
       or sale_row.shop_id is distinct from op.shop_id
       or sale_row.shop_session_id is distinct from op.shop_session_id
       or sale_row.actor_user_id is distinct from op.actor_user_id then
      raise exception 'sale requires matching accepted sale.create operation' using errcode='23514';
    end if;
  end if;
end;
$function$;
create function private.check_operation_sale_commit()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  if tg_table_name='operations' then perform private.assert_operation_sale_commit(new.shop_id,new.operation_id);
  else perform private.assert_operation_sale_commit(new.shop_id,new.operation_id); end if;
  return null;
end;
$function$;
create constraint trigger operation_sale_guard_from_operation after insert or update on public.operations
deferrable initially deferred for each row execute function private.check_operation_sale_commit();
create constraint trigger operation_sale_guard_from_sale after insert on public.sales
deferrable initially deferred for each row execute function private.check_operation_sale_commit();

create function private.reject_sales_truncate()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin raise exception 'sales are immutable' using errcode='23514'; end;
$function$;
create trigger sales_no_truncate before truncate on public.sales for each statement execute function private.reject_sales_truncate();
create trigger sale_lines_no_truncate before truncate on public.sale_lines for each statement execute function private.reject_sales_truncate();

alter table public.sales enable row level security;
alter table public.sale_lines enable row level security;
revoke all on table public.sales, public.sale_lines from public, anon, authenticated, service_role;
grant select on table public.sales, public.sale_lines to service_role;

revoke all on function private.guard_operation_type_registry() from public, anon, authenticated;
revoke all on function private.guard_sale_mutation(), private.guard_sale_line_mutation(), private.reject_sales_truncate() from public, anon, authenticated;
revoke all on function private.assert_sale_commit(uuid,uuid), private.check_sale_commit() from public, anon, authenticated;
revoke all on function private.assert_operation_sale_commit(uuid,uuid), private.check_operation_sale_commit() from public, anon, authenticated;

commit;
