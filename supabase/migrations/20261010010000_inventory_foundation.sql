begin;

-- Catalogue combinations stay narrow; digital services retain Sprint 4 behavior.
alter table public.products drop constraint products_kind_unit_mode_check;
alter table public.products add constraint products_kind_unit_mode_check check (
  (kind='physical' and pricing_mode in ('fixed','not_for_sale')) or
  (kind='digital_service' and unit_code='each' and pricing_mode in ('fixed','entered_at_sale'))
);
alter table public.products add constraint products_inventory_snapshot_unique
  unique(id,shop_id,kind,unit_code);
alter table public.products add constraint products_inventory_physical_check
  check(kind='physical' or pricing_mode<>'not_for_sale');
create or replace function private.assert_product_pricing(target_product_id uuid)
returns void language plpgsql security definer set search_path = '' as $function$
declare mode_value public.pricing_mode; price_count bigint; current_count bigint;
begin
  select p.pricing_mode into mode_value from public.products p where p.id=target_product_id;
  if not found then return; end if;
  select count(*),count(*) filter(where pp.superseded_at is null) into price_count,current_count
    from public.product_prices pp where pp.product_id=target_product_id;
  if mode_value='fixed' and current_count<>1 then raise exception 'fixed products require exactly one current price' using errcode='23514'; end if;
  if mode_value='entered_at_sale' and price_count<>0 then raise exception 'entered-at-sale products cannot have price history' using errcode='23514'; end if;
  if mode_value='not_for_sale' and price_count<>0 then raise exception 'not-for-sale products cannot have price history' using errcode='23514'; end if;
end;
$function$;

create table public.suppliers (
 id uuid not null, shop_id uuid not null references public.shops(id) on delete restrict,
 name text not null check(length(btrim(name)) between 1 and 120), is_active boolean not null default true,
 created_at timestamptz not null default clock_timestamp(), created_by uuid not null references auth.users(id) on delete restrict,
 updated_at timestamptz not null default clock_timestamp(), updated_by uuid not null references auth.users(id) on delete restrict,
 primary key(shop_id,id), unique(shop_id,id)
);
create unique index suppliers_name_uidx on public.suppliers(shop_id,lower(normalize(regexp_replace(btrim(name),'[[:space:]]+',' ','g'),NFC)));
create function private.guard_supplier_mutation() returns trigger language plpgsql security definer set search_path='' as $function$
begin
 if tg_op='DELETE' then raise exception 'suppliers cannot be deleted' using errcode='23514'; end if;
 if current_setting('avyl.supplier_write',true) is distinct from new.shop_id::text||':'||new.id::text or new.updated_by is distinct from (select auth.uid()) then
  raise exception 'supplier change requires trusted owner command' using errcode='42501'; end if;
 if tg_op='UPDATE' and (new.shop_id is distinct from old.shop_id or new.id is distinct from old.id or new.created_at is distinct from old.created_at or new.created_by is distinct from old.created_by or new.updated_at<=old.updated_at) then
  raise exception 'supplier identity is immutable' using errcode='23514'; end if;
 new.name:=regexp_replace(btrim(new.name),'[[:space:]]+',' ','g'); return new;
end; $function$;
create trigger suppliers_guard before insert or update or delete on public.suppliers for each row execute function private.guard_supplier_mutation();

create table public.purchases (
 id uuid not null, shop_id uuid not null, operation_id uuid not null, shop_session_id uuid not null,
 actor_user_id uuid not null references auth.users(id) on delete restrict,
 origin text not null check(origin in ('owner_procurement','emergency_local')),
 supplier_id uuid, supplier_name text not null check(length(btrim(supplier_name)) between 1 and 120),
 purchase_date date not null, recorded_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,id), unique(shop_id,operation_id),
 foreign key(shop_id,operation_id,shop_session_id,actor_user_id) references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
 foreign key(shop_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict,
 foreign key(shop_id,supplier_id) references public.suppliers(shop_id,id) on delete restrict,
 check((origin='owner_procurement' and supplier_id is not null) or (origin='emergency_local' and supplier_id is null))
);
create index purchases_shop_recent_idx on public.purchases(shop_id,recorded_at desc);
create table public.purchase_lines (
 id uuid not null, shop_id uuid not null, purchase_id uuid not null, product_id uuid not null,
 product_kind public.product_kind not null default 'physical' check(product_kind='physical'), unit_code text not null,
 product_name text not null check(length(btrim(product_name)) between 1 and 120), quantity numeric(14,3) not null check(quantity>0),
 primary key(shop_id,id), unique(shop_id,purchase_id,id), unique(shop_id,purchase_id,id,product_id),
 foreign key(shop_id,purchase_id) references public.purchases(shop_id,id) on delete restrict,
 foreign key(product_id,shop_id,product_kind,unit_code) references public.products(id,shop_id,kind,unit_code) on delete restrict,
 foreign key(unit_code) references public.units(code) on update restrict on delete restrict
);
create index purchase_lines_product_idx on public.purchase_lines(shop_id,product_id);
create table public.purchase_line_costs (
 shop_id uuid not null, purchase_line_id uuid not null, line_cost_cents bigint not null check(line_cost_cents>0),
 primary key(shop_id,purchase_line_id), foreign key(shop_id,purchase_line_id) references public.purchase_lines(shop_id,id) on delete restrict
);
create table public.receipts (
 id uuid not null, shop_id uuid not null, purchase_id uuid not null, operation_id uuid not null,
 shop_session_id uuid not null, actor_user_id uuid not null references auth.users(id) on delete restrict,
 recorded_at timestamptz not null default clock_timestamp(), primary key(shop_id,id), unique(shop_id,operation_id), unique(shop_id,id,purchase_id),
 foreign key(shop_id,purchase_id) references public.purchases(shop_id,id) on delete restrict,
 foreign key(shop_id,operation_id,shop_session_id,actor_user_id) references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
 foreign key(shop_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict
);
create table public.receipt_lines (
 id uuid not null, shop_id uuid not null, receipt_id uuid not null, purchase_id uuid not null,
 purchase_line_id uuid not null, product_id uuid not null, product_kind public.product_kind not null default 'physical' check(product_kind='physical'),
 unit_code text not null, quantity numeric(14,3) not null check(quantity>0), primary key(shop_id,id), unique(shop_id,id),
 unique(shop_id,receipt_id,purchase_line_id),
 foreign key(shop_id,receipt_id,purchase_id) references public.receipts(shop_id,id,purchase_id) on delete restrict,
 foreign key(shop_id,purchase_id,purchase_line_id,product_id) references public.purchase_lines(shop_id,purchase_id,id,product_id) on delete restrict,
 foreign key(product_id,shop_id,product_kind,unit_code) references public.products(id,shop_id,kind,unit_code) on delete restrict,
 foreign key(unit_code) references public.units(code) on update restrict on delete restrict
);

create table public.inventory_conversions (
 id uuid not null, shop_id uuid not null, operation_id uuid not null, shop_session_id uuid not null,
 actor_user_id uuid not null references auth.users(id) on delete restrict, recorded_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,id), unique(shop_id,operation_id),
 foreign key(shop_id,operation_id,shop_session_id,actor_user_id) references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
 foreign key(shop_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict
);
create table public.conversion_lines (
 id uuid not null, shop_id uuid not null, conversion_id uuid not null, role text not null check(role in ('input','output')),
 product_id uuid not null, product_kind public.product_kind not null default 'physical' check(product_kind='physical'), unit_code text not null,
 quantity numeric(14,3) not null check(quantity>0), declared_loss numeric(14,3) not null default 0 check(declared_loss>=0 and declared_loss<=quantity),
 primary key(shop_id,id), unique(shop_id,conversion_id,role,product_id),
 foreign key(shop_id,conversion_id) references public.inventory_conversions(shop_id,id) on delete restrict,
 foreign key(product_id,shop_id,product_kind,unit_code) references public.products(id,shop_id,kind,unit_code) on delete restrict,
 foreign key(unit_code) references public.units(code) on update restrict on delete restrict,
 check((role='input') or declared_loss=0)
);
create table public.stock_write_offs (
 id uuid not null, shop_id uuid not null, operation_id uuid not null, shop_session_id uuid not null,
 actor_user_id uuid not null references auth.users(id) on delete restrict, recorded_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,id), unique(shop_id,operation_id),
 foreign key(shop_id,operation_id,shop_session_id,actor_user_id) references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
 foreign key(shop_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict
);
create table public.stock_write_off_lines (
 id uuid not null, shop_id uuid not null, write_off_id uuid not null, product_id uuid not null,
 product_kind public.product_kind not null default 'physical' check(product_kind='physical'), unit_code text not null,
 quantity numeric(14,3) not null check(quantity>0), reason_code text not null check(reason_code in ('damaged','expired','lost')),
 primary key(shop_id,id), unique(shop_id,write_off_id,product_id),
 foreign key(shop_id,write_off_id) references public.stock_write_offs(shop_id,id) on delete restrict,
 foreign key(product_id,shop_id,product_kind,unit_code) references public.products(id,shop_id,kind,unit_code) on delete restrict,
 foreign key(unit_code) references public.units(code) on update restrict on delete restrict
);
create table public.inventory_openings (
 id uuid not null, shop_id uuid not null, operation_id uuid not null, shop_session_id uuid not null,
 actor_user_id uuid not null references auth.users(id) on delete restrict, recorded_at timestamptz not null default clock_timestamp(),
 primary key(shop_id,id), unique(shop_id,operation_id),
 foreign key(shop_id,operation_id,shop_session_id,actor_user_id) references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
 foreign key(shop_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict
);
create table public.inventory_opening_lines (
 id uuid not null, shop_id uuid not null, opening_id uuid not null, product_id uuid not null,
 product_kind public.product_kind not null default 'physical' check(product_kind='physical'), unit_code text not null,
 quantity numeric(14,3) not null check(quantity>0), primary key(shop_id,id), unique(shop_id,product_id),
 foreign key(shop_id,opening_id) references public.inventory_openings(shop_id,id) on delete restrict,
 foreign key(product_id,shop_id,product_kind,unit_code) references public.products(id,shop_id,kind,unit_code) on delete restrict,
 foreign key(unit_code) references public.units(code) on update restrict on delete restrict
);

create table public.inventory_movements (
 id uuid primary key default gen_random_uuid(), shop_id uuid not null, product_id uuid not null,
 product_kind public.product_kind not null default 'physical' check(product_kind='physical'), unit_code text not null,
 quantity_delta numeric(14,3) not null check(quantity_delta<>0), movement_type text not null check(movement_type in ('opening_balance','receipt','conversion_output','sale','conversion_input','write_off')),
 sale_line_id uuid, receipt_line_id uuid, conversion_line_id uuid, write_off_line_id uuid, opening_line_id uuid,
 operation_id uuid not null, shop_session_id uuid not null, actor_user_id uuid not null references auth.users(id) on delete restrict,
 recorded_at timestamptz not null default clock_timestamp(),
 constraint inventory_movements_one_source check(num_nonnulls(sale_line_id,receipt_line_id,conversion_line_id,write_off_line_id,opening_line_id)=1),
 constraint inventory_movements_sign check((movement_type in ('opening_balance','receipt','conversion_output') and quantity_delta>0) or (movement_type in ('sale','conversion_input','write_off') and quantity_delta<0)),
 foreign key(product_id,shop_id,product_kind,unit_code) references public.products(id,shop_id,kind,unit_code) on delete restrict,
 foreign key(unit_code) references public.units(code) on update restrict on delete restrict,
 foreign key(shop_id,operation_id,shop_session_id,actor_user_id) references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
 foreign key(shop_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict,
 foreign key(shop_id,sale_line_id) references public.sale_lines(shop_id,id) on delete restrict,
 foreign key(shop_id,receipt_line_id) references public.receipt_lines(shop_id,id) on delete restrict,
 foreign key(shop_id,conversion_line_id) references public.conversion_lines(shop_id,id) on delete restrict,
 foreign key(shop_id,write_off_line_id) references public.stock_write_off_lines(shop_id,id) on delete restrict,
 foreign key(shop_id,opening_line_id) references public.inventory_opening_lines(shop_id,id) on delete restrict,
 check((movement_type='sale' and sale_line_id is not null) or (movement_type='receipt' and receipt_line_id is not null) or
 (movement_type in ('conversion_input','conversion_output') and conversion_line_id is not null) or
 (movement_type='write_off' and write_off_line_id is not null) or (movement_type='opening_balance' and opening_line_id is not null))
);
alter table public.suppliers enable row level security;
alter table public.purchases enable row level security;
alter table public.purchase_lines enable row level security;
alter table public.purchase_line_costs enable row level security;
alter table public.receipts enable row level security;
alter table public.receipt_lines enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.inventory_conversions enable row level security;
alter table public.conversion_lines enable row level security;
alter table public.stock_write_offs enable row level security;
alter table public.stock_write_off_lines enable row level security;
alter table public.inventory_openings enable row level security;
alter table public.inventory_opening_lines enable row level security;
create unique index inventory_movement_sale_source_uidx on public.inventory_movements(shop_id,sale_line_id) where sale_line_id is not null;
create unique index inventory_movement_receipt_source_uidx on public.inventory_movements(shop_id,receipt_line_id) where receipt_line_id is not null;
create unique index inventory_movement_conversion_source_uidx on public.inventory_movements(shop_id,conversion_line_id) where conversion_line_id is not null;
create unique index inventory_movement_write_off_source_uidx on public.inventory_movements(shop_id,write_off_line_id) where write_off_line_id is not null;
create unique index inventory_movement_opening_source_uidx on public.inventory_movements(shop_id,opening_line_id) where opening_line_id is not null;
create index inventory_movements_product_recent_idx on public.inventory_movements(shop_id,product_id,recorded_at desc,id desc);
create index inventory_movements_operation_idx on public.inventory_movements(shop_id,operation_id);
create index receipts_purchase_idx on public.receipts(shop_id,purchase_id,recorded_at);

-- Precision is a database invariant, including directly attempted writes.
create function private.guard_inventory_quantity_precision()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare unit_precision smallint; qty numeric; loss numeric;
begin
  if tg_table_name='sale_lines' then qty:=new.quantity;
  elsif tg_table_name='purchase_lines' then qty:=new.quantity;
  elsif tg_table_name='receipt_lines' then qty:=new.quantity;
  elsif tg_table_name='conversion_lines' then qty:=new.quantity; loss:=new.declared_loss;
  elsif tg_table_name='stock_write_off_lines' then qty:=new.quantity;
  elsif tg_table_name='inventory_opening_lines' then qty:=new.quantity;
  else qty:=abs(new.quantity_delta); end if;
  select u.max_decimals into unit_precision from public.units u where u.code=new.unit_code;
  if unit_precision is null or qty*power(10::numeric,unit_precision)<>trunc(qty*power(10::numeric,unit_precision))
     or (loss is not null and loss*power(10::numeric,unit_precision)<>trunc(loss*power(10::numeric,unit_precision))) then
    raise exception 'quantity_invalid_for_unit' using errcode='23514';
  end if;
  return new;
end;
$function$;
create trigger purchase_lines_precision before insert or update on public.purchase_lines for each row execute function private.guard_inventory_quantity_precision();
create trigger receipt_lines_precision before insert or update on public.receipt_lines for each row execute function private.guard_inventory_quantity_precision();
create trigger conversion_lines_precision before insert or update on public.conversion_lines for each row execute function private.guard_inventory_quantity_precision();
create trigger write_off_lines_precision before insert or update on public.stock_write_off_lines for each row execute function private.guard_inventory_quantity_precision();
create trigger opening_lines_precision before insert or update on public.inventory_opening_lines for each row execute function private.guard_inventory_quantity_precision();
create trigger inventory_movements_precision before insert or update on public.inventory_movements for each row execute function private.guard_inventory_quantity_precision();
create trigger sale_lines_precision before insert or update on public.sale_lines for each row execute function private.guard_inventory_quantity_precision();

-- A migration-time, deterministic source-proven backfill; no row-count assumption.
insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,sale_line_id,operation_id,shop_session_id,actor_user_id,recorded_at)
select sl.shop_id,sl.product_id,sl.product_kind,sl.unit_code,-sl.quantity,'sale',sl.id,s.operation_id,s.shop_session_id,s.actor_user_id,s.recorded_at
from public.sale_lines sl join public.sales s on s.shop_id=sl.shop_id and s.id=sl.sale_id
where sl.product_kind='physical' and not exists(select 1 from public.inventory_movements m where m.shop_id=sl.shop_id and m.sale_line_id=sl.id)
order by s.recorded_at,s.operation_id,sl.line_number,sl.id;
do $block$ begin
  if exists(select 1 from public.sale_lines sl where sl.product_kind='physical' and
    (select count(*) from public.inventory_movements m where m.shop_id=sl.shop_id and m.sale_line_id=sl.id)<>1) then
    raise exception 'historical physical sale movement backfill incomplete';
  end if;
end $block$;

alter table public.sale_lines add constraint sale_lines_sellable_only_check check(pricing_mode<>'not_for_sale');

create function private.guard_inventory_movement()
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
    (new.movement_type='opening_balance' and op_type='inventory.opening_balance')) then
    raise exception 'movement operation type mismatch' using errcode='23514';
  end if;
  return new;
end;
$function$;
create trigger inventory_movements_guard before insert or update or delete on public.inventory_movements for each row execute function private.guard_inventory_movement();

-- Typed source rows are immutable; suppliers remain the only mutable new master data.
create function private.guard_inventory_fact()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare expected text; source_operation_id uuid; operation_type text; allowed boolean;
begin
 if tg_op<>'INSERT' then raise exception 'inventory facts are immutable' using errcode='23514'; end if;
 if tg_table_name='purchases' then source_operation_id:=new.operation_id;
 elsif tg_table_name='receipts' then source_operation_id:=new.operation_id;
 elsif tg_table_name='inventory_conversions' then source_operation_id:=new.operation_id;
 elsif tg_table_name='stock_write_offs' then source_operation_id:=new.operation_id;
 elsif tg_table_name='inventory_openings' then source_operation_id:=new.operation_id;
 else
   if tg_table_name='purchase_lines' then select p.operation_id into source_operation_id from public.purchases p where p.shop_id=new.shop_id and p.id=new.purchase_id;
   elsif tg_table_name='purchase_line_costs' then select p.operation_id into source_operation_id from public.purchase_lines l join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where l.shop_id=new.shop_id and l.id=new.purchase_line_id;
   elsif tg_table_name='receipt_lines' then select r.operation_id into source_operation_id from public.receipts r where r.shop_id=new.shop_id and r.id=new.receipt_id;
   elsif tg_table_name='conversion_lines' then select c.operation_id into source_operation_id from public.inventory_conversions c where c.shop_id=new.shop_id and c.id=new.conversion_id;
   elsif tg_table_name='stock_write_off_lines' then select w.operation_id into source_operation_id from public.stock_write_offs w where w.shop_id=new.shop_id and w.id=new.write_off_id;
   else select o.operation_id into source_operation_id from public.inventory_openings o where o.shop_id=new.shop_id and o.id=new.opening_id; end if;
 end if;
 expected:=new.shop_id::text||':'||source_operation_id::text;
 if source_operation_id is null or current_setting('avyl.operation_claim',true) is distinct from expected or current_setting('avyl.operation_execute',true) is distinct from expected or current_setting('avyl.inventory_write',true) is distinct from expected then
   raise exception 'inventory fact requires trusted typed execution' using errcode='42501';
 end if;
 select o.operation_type into operation_type from public.operations o where o.shop_id=new.shop_id and o.operation_id=source_operation_id;
 allowed:=case tg_table_name
  when 'purchases' then (operation_type='purchase.record' and (to_jsonb(new)->>'origin')='owner_procurement') or (operation_type='purchase.record_emergency' and (to_jsonb(new)->>'origin')='emergency_local')
  when 'purchase_lines' then operation_type in ('purchase.record','purchase.record_emergency')
  when 'purchase_line_costs' then operation_type in ('purchase.record','purchase.record_emergency')
  when 'receipts' then operation_type in ('purchase.receive','purchase.record_emergency')
  when 'receipt_lines' then operation_type in ('purchase.receive','purchase.record_emergency')
  when 'inventory_conversions' then operation_type='inventory.convert'
  when 'conversion_lines' then operation_type='inventory.convert'
  when 'stock_write_offs' then operation_type='inventory.write_off'
  when 'stock_write_off_lines' then operation_type='inventory.write_off'
  when 'inventory_openings' then operation_type='inventory.opening_balance'
  when 'inventory_opening_lines' then operation_type='inventory.opening_balance'
  else false end;
 if not coalesce(allowed,false) then raise exception 'inventory source operation type mismatch' using errcode='23514'; end if;
 return new;
end;
$function$;
create trigger purchases_guard before insert or update or delete on public.purchases for each row execute function private.guard_inventory_fact();
create trigger purchase_lines_guard before insert or update or delete on public.purchase_lines for each row execute function private.guard_inventory_fact();
create trigger purchase_line_costs_guard before insert or update or delete on public.purchase_line_costs for each row execute function private.guard_inventory_fact();
create trigger receipts_guard before insert or update or delete on public.receipts for each row execute function private.guard_inventory_fact();
create trigger receipt_lines_guard before insert or update or delete on public.receipt_lines for each row execute function private.guard_inventory_fact();
create trigger conversions_guard before insert or update or delete on public.inventory_conversions for each row execute function private.guard_inventory_fact();
create trigger conversion_lines_guard before insert or update or delete on public.conversion_lines for each row execute function private.guard_inventory_fact();
create trigger write_offs_guard before insert or update or delete on public.stock_write_offs for each row execute function private.guard_inventory_fact();
create trigger write_off_lines_guard before insert or update or delete on public.stock_write_off_lines for each row execute function private.guard_inventory_fact();
create trigger openings_guard before insert or update or delete on public.inventory_openings for each row execute function private.guard_inventory_fact();
create trigger opening_lines_guard before insert or update or delete on public.inventory_opening_lines for each row execute function private.guard_inventory_fact();

create function private.reject_inventory_truncate() returns trigger language plpgsql security definer set search_path='' as $function$
begin raise exception 'inventory facts are immutable' using errcode='23514'; end; $function$;
create trigger suppliers_no_truncate before truncate on public.suppliers for each statement execute function private.reject_inventory_truncate();
do $block$ declare t text; begin foreach t in array array['purchases','purchase_lines','purchase_line_costs','receipts','receipt_lines','inventory_conversions','conversion_lines','stock_write_offs','stock_write_off_lines','inventory_openings','inventory_opening_lines','inventory_movements'] loop execute format('create trigger %I before truncate on public.%I for each statement execute function private.reject_inventory_truncate()',t||'_no_truncate',t); end loop; end $block$;

-- Deferred source completeness, including historical physical sales.
create function private.assert_inventory_source(target_shop uuid,target_operation uuid)
returns void language plpgsql security definer set search_path='' as $function$
declare op public.operations; bad boolean;
begin
 select * into op from public.operations where shop_id=target_shop and operation_id=target_operation;
 if not found then return; end if;
 if op.state<>'accepted' then
  if exists(select 1 from public.inventory_movements m where m.shop_id=target_shop and m.operation_id=target_operation)
   or exists(select 1 from public.sales s where s.shop_id=target_shop and s.operation_id=target_operation)
   or exists(select 1 from public.purchases p where p.shop_id=target_shop and p.operation_id=target_operation)
   or exists(select 1 from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation)
   or exists(select 1 from public.inventory_conversions c where c.shop_id=target_shop and c.operation_id=target_operation)
   or exists(select 1 from public.stock_write_offs w where w.shop_id=target_shop and w.operation_id=target_operation)
   or exists(select 1 from public.inventory_openings o where o.shop_id=target_shop and o.operation_id=target_operation) then
   raise exception 'non-accepted operation cannot own inventory facts' using errcode='23514';
  end if;
  return;
 end if;
 if op.operation_type='sale.create' then
  select exists(select 1 from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.sale_line_id=l.id
   where l.shop_id=target_shop and s.operation_id=target_operation and ((l.product_kind='physical' and (m.id is null or m.movement_type<>'sale' or m.quantity_delta<>-l.quantity or m.product_id<>l.product_id or m.operation_id<>s.operation_id or m.shop_session_id<>s.shop_session_id or m.actor_user_id<>s.actor_user_id)) or (l.product_kind='digital_service' and m.id is not null))) into bad;
  if bad then raise exception 'sale source movement invariant failed' using errcode='23514'; end if;
 end if;
 if op.operation_type='purchase.record' and (select count(*) from public.purchases p where p.shop_id=target_shop and p.operation_id=target_operation and p.origin='owner_procurement')<>1 then raise exception 'accepted purchase.record must own one owner purchase' using errcode='23514'; end if;
 if op.operation_type='purchase.record' and (select count(*) from public.purchase_lines l join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation)<1 then raise exception 'purchase requires lines' using errcode='23514'; end if;
 if op.operation_type='purchase.record' and (select count(*) from public.purchase_line_costs c join public.purchase_lines l on l.shop_id=c.shop_id and l.id=c.purchase_line_id join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation)<>(select count(*) from public.purchase_lines l join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation) then raise exception 'purchase lines require costs' using errcode='23514'; end if;
 if op.operation_type='purchase.record' and (exists(select 1 from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation) or exists(select 1 from public.inventory_movements m where m.shop_id=target_shop and m.operation_id=target_operation)) then raise exception 'purchase.record has no receipt or movement' using errcode='23514'; end if;
 if op.operation_type='purchase.receive' and (select count(*) from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation)<>1 then raise exception 'accepted purchase.receive must own one receipt' using errcode='23514'; end if;
 if op.operation_type in ('purchase.receive','purchase.record_emergency') and (select count(*) from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id where r.shop_id=target_shop and r.operation_id=target_operation)<1 then raise exception 'receipt requires lines' using errcode='23514'; end if;
 if op.operation_type in ('purchase.receive','purchase.record_emergency') and exists(select 1 from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.receipt_line_id=l.id where r.shop_id=target_shop and r.operation_id=target_operation and (m.id is null or m.movement_type<>'receipt' or m.quantity_delta<>l.quantity or m.product_id<>l.product_id or m.operation_id<>r.operation_id or m.shop_session_id<>r.shop_session_id or m.actor_user_id<>r.actor_user_id)) then raise exception 'receipt movement invariant failed' using errcode='23514'; end if;
 if op.operation_type='purchase.record_emergency' and ((select count(*) from public.purchases p where p.shop_id=target_shop and p.operation_id=target_operation and p.origin='emergency_local')<>1 or (select count(*) from public.receipts r where r.shop_id=target_shop and r.operation_id=target_operation)<>1 or (select count(*) from public.purchase_lines l join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id=target_shop and p.operation_id=target_operation)<>(select count(*) from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id where r.shop_id=target_shop and r.operation_id=target_operation)) then raise exception 'emergency purchase pairing invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.convert' and ((select count(*) from public.inventory_conversions c where c.shop_id=target_shop and c.operation_id=target_operation)<>1 or (select count(*) from public.conversion_lines l join public.inventory_conversions c on c.shop_id=l.shop_id and c.id=l.conversion_id where c.shop_id=target_shop and c.operation_id=target_operation and l.role='input')<1 or (select count(*) from public.conversion_lines l join public.inventory_conversions c on c.shop_id=l.shop_id and c.id=l.conversion_id where c.shop_id=target_shop and c.operation_id=target_operation and l.role='output')<1) then raise exception 'conversion shape invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.convert' and exists(select 1 from public.conversion_lines l join public.inventory_conversions c on c.shop_id=l.shop_id and c.id=l.conversion_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.conversion_line_id=l.id where c.shop_id=target_shop and c.operation_id=target_operation and (m.id is null or m.product_id<>l.product_id or m.operation_id<>c.operation_id or m.shop_session_id<>c.shop_session_id or m.actor_user_id<>c.actor_user_id or (l.role='input' and (m.movement_type<>'conversion_input' or m.quantity_delta<>-l.quantity)) or (l.role='output' and (m.movement_type<>'conversion_output' or m.quantity_delta<>l.quantity)))) then raise exception 'conversion movement invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.write_off' and ((select count(*) from public.stock_write_offs w where w.shop_id=target_shop and w.operation_id=target_operation)<>1 or (select count(*) from public.stock_write_off_lines l join public.stock_write_offs w on w.shop_id=l.shop_id and w.id=l.write_off_id where w.shop_id=target_shop and w.operation_id=target_operation)<1) then raise exception 'write-off shape invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.write_off' and exists(select 1 from public.stock_write_off_lines l join public.stock_write_offs w on w.shop_id=l.shop_id and w.id=l.write_off_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.write_off_line_id=l.id where w.shop_id=target_shop and w.operation_id=target_operation and (m.id is null or m.movement_type<>'write_off' or m.quantity_delta<>-l.quantity or m.product_id<>l.product_id or m.operation_id<>w.operation_id or m.shop_session_id<>w.shop_session_id or m.actor_user_id<>w.actor_user_id)) then raise exception 'write-off movement invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.opening_balance' and ((select count(*) from public.inventory_openings o where o.shop_id=target_shop and o.operation_id=target_operation)<>1 or (select count(*) from public.inventory_opening_lines l join public.inventory_openings o on o.shop_id=l.shop_id and o.id=l.opening_id where o.shop_id=target_shop and o.operation_id=target_operation)<1) then raise exception 'opening shape invariant failed' using errcode='23514'; end if;
 if op.operation_type='inventory.opening_balance' and exists(select 1 from public.inventory_opening_lines l join public.inventory_openings o on o.shop_id=l.shop_id and o.id=l.opening_id left join public.inventory_movements m on m.shop_id=l.shop_id and m.opening_line_id=l.id where o.shop_id=target_shop and o.operation_id=target_operation and (m.id is null or m.movement_type<>'opening_balance' or m.quantity_delta<>l.quantity or m.product_id<>l.product_id or m.operation_id<>o.operation_id or m.shop_session_id<>o.shop_session_id or m.actor_user_id<>o.actor_user_id)) then raise exception 'opening movement invariant failed' using errcode='23514'; end if;
 if exists(select 1 from public.inventory_movements m where m.shop_id=target_shop and m.operation_id=target_operation and
  ((m.sale_line_id is not null and not exists(select 1 from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id where l.shop_id=m.shop_id and l.id=m.sale_line_id and s.operation_id=m.operation_id and m.movement_type='sale' and m.quantity_delta=-l.quantity)) or
   (m.receipt_line_id is not null and not exists(select 1 from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id where l.shop_id=m.shop_id and l.id=m.receipt_line_id and r.operation_id=m.operation_id and m.movement_type='receipt' and m.quantity_delta=l.quantity)) or
   (m.conversion_line_id is not null and not exists(select 1 from public.conversion_lines l join public.inventory_conversions c on c.shop_id=l.shop_id and c.id=l.conversion_id where l.shop_id=m.shop_id and l.id=m.conversion_line_id and c.operation_id=m.operation_id and ((l.role='input' and m.movement_type='conversion_input' and m.quantity_delta=-l.quantity) or (l.role='output' and m.movement_type='conversion_output' and m.quantity_delta=l.quantity)))) or
   (m.write_off_line_id is not null and not exists(select 1 from public.stock_write_off_lines l join public.stock_write_offs w on w.shop_id=l.shop_id and w.id=l.write_off_id where l.shop_id=m.shop_id and l.id=m.write_off_line_id and w.operation_id=m.operation_id and m.movement_type='write_off' and m.quantity_delta=-l.quantity)) or
   (m.opening_line_id is not null and not exists(select 1 from public.inventory_opening_lines l join public.inventory_openings o on o.shop_id=l.shop_id and o.id=l.opening_id where l.shop_id=m.shop_id and l.id=m.opening_line_id and o.operation_id=m.operation_id and m.movement_type='opening_balance' and m.quantity_delta=l.quantity)))) then raise exception 'orphan inventory movement' using errcode='23514'; end if;
end; $function$;
create function private.check_inventory_source() returns trigger language plpgsql security definer set search_path='' as $function$
declare shop uuid; op uuid;
begin
 if tg_table_name='operations' then shop:=new.shop_id; op:=new.operation_id;
 elsif tg_table_name='sales' then shop:=new.shop_id; op:=new.operation_id;
 elsif tg_table_name='sale_lines' then select s.operation_id into op from public.sales s where s.shop_id=new.shop_id and s.id=new.sale_id; shop:=new.shop_id;
 elsif tg_table_name='inventory_movements' then shop:=new.shop_id; op:=new.operation_id;
 else return null; end if;
 perform private.assert_inventory_source(shop,op); return null;
end; $function$;
create constraint trigger inventory_source_operation_guard after insert or update on public.operations deferrable initially deferred for each row execute function private.check_inventory_source();
create constraint trigger inventory_source_sale_guard after insert on public.sales deferrable initially deferred for each row execute function private.check_inventory_source();
create constraint trigger inventory_source_sale_line_guard after insert on public.sale_lines deferrable initially deferred for each row execute function private.check_inventory_source();
create constraint trigger inventory_source_movement_guard after insert on public.inventory_movements deferrable initially deferred for each row execute function private.check_inventory_source();

-- Opening must be the earliest source event; UUID is the deterministic tie breaker.
create function private.assert_opening_earliest(target_shop uuid,target_product uuid) returns void language plpgsql security definer set search_path='' as $function$
begin
 if exists(select 1 from public.inventory_movements o join public.inventory_movements earlier on earlier.shop_id=o.shop_id and earlier.product_id=o.product_id
   where o.shop_id=target_shop and o.product_id=target_product and o.opening_line_id is not null and (earlier.recorded_at,earlier.id)<(o.recorded_at,o.id)) then
   raise exception 'opening movement must be earliest' using errcode='23514'; end if;
end; $function$;
create function private.check_opening_earliest() returns trigger language plpgsql security definer set search_path='' as $function$
begin perform private.assert_opening_earliest(new.shop_id,new.product_id); return null; end; $function$;
create constraint trigger opening_earliest_guard after insert on public.inventory_movements deferrable initially deferred for each row execute function private.check_opening_earliest();

revoke all on public.suppliers,public.purchases,public.purchase_lines,public.purchase_line_costs,public.receipts,public.receipt_lines,public.inventory_movements,public.inventory_conversions,public.conversion_lines,public.stock_write_offs,public.stock_write_off_lines,public.inventory_openings,public.inventory_opening_lines from public,anon,authenticated;
revoke all on function private.guard_inventory_quantity_precision(),private.guard_inventory_movement(),private.guard_inventory_fact(),private.guard_supplier_mutation(),private.reject_inventory_truncate(),private.assert_inventory_source(uuid,uuid),private.check_inventory_source(),private.assert_opening_earliest(uuid,uuid),private.check_opening_earliest() from public,anon,authenticated;
grant select on public.suppliers,public.purchases,public.purchase_lines,public.purchase_line_costs,public.receipts,public.receipt_lines,public.inventory_movements,public.inventory_conversions,public.conversion_lines,public.stock_write_offs,public.stock_write_off_lines,public.inventory_openings,public.inventory_opening_lines to service_role;
revoke insert,update,delete,truncate on public.suppliers,public.purchases,public.purchase_lines,public.purchase_line_costs,public.receipts,public.receipt_lines,public.inventory_movements,public.inventory_conversions,public.conversion_lines,public.stock_write_offs,public.stock_write_off_lines,public.inventory_openings,public.inventory_opening_lines from service_role;

commit;
