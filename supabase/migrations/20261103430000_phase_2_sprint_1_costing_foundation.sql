begin;

-- Inert Phase 2 costing storage. No row is seeded and no existing writer is changed.
-- The private schema is intentionally not a PostgREST exposed schema.

create unique index inventory_movements_shop_id_seq_fk_uidx
  on public.inventory_movements(shop_id,id,ledger_seq);

create table private.inventory_costing_activations (
  shop_id uuid not null,
  activation_id uuid not null default gen_random_uuid(),
  activated_at timestamptz not null,
  activated_by uuid not null,
  operation_id uuid not null,
  shop_session_id uuid not null,
  calculation_contract_version text not null
    check(calculation_contract_version ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  primary key(shop_id,activation_id),
  unique(shop_id),
  unique(shop_id,activation_id,calculation_contract_version),
  foreign key(shop_id) references public.shops(id) on delete restrict,
  foreign key(shop_id,operation_id,shop_session_id,activated_by)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
  foreign key(shop_session_id,shop_id)
    references public.shop_sessions(id,shop_id) on delete restrict,
  foreign key(activated_by) references auth.users(id) on delete restrict
);
comment on table private.inventory_costing_activations is
  'Per-shop prospective costing cutover record. Batch 1 creates no rows and grants no insert pathway.';

create table private.inventory_cost_entries (
  shop_id uuid not null,
  entry_id uuid not null default gen_random_uuid(),
  entry_purpose text not null check(entry_purpose in ('inventory_movement','cost_adjustment','sale_snapshot')),
  activation_id uuid,
  calculation_contract_version text not null
    check(calculation_contract_version ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  product_id uuid not null,
  product_kind public.product_kind not null default 'physical' check(product_kind='physical'),
  unit_code text not null,
  cost_state text not null check(cost_state in ('KNOWN','UNKNOWN','PARTIAL')),

  -- Each rational is stored as integer NUMERIC numerator/denominator. No decimal scale or
  -- floating point approximation is introduced; JSON boundaries serialize both as strings.
  quantity_numerator numeric not null,
  quantity_denominator numeric not null,
  costed_quantity_numerator numeric not null,
  costed_quantity_denominator numeric not null,
  uncosted_quantity_numerator numeric not null,
  uncosted_quantity_denominator numeric not null,
  value_minor_numerator numeric,
  value_minor_denominator numeric,

  movement_id uuid,
  movement_ledger_seq bigint,
  sale_line_id uuid,
  source_kind text not null check(source_kind ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  source_id uuid not null,

  operation_id uuid not null,
  shop_session_id uuid not null,
  actor_user_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),

  primary key(shop_id,entry_id),
  foreign key(shop_id,activation_id,calculation_contract_version)
    references private.inventory_costing_activations(shop_id,activation_id,calculation_contract_version)
    on delete restrict,
  foreign key(product_id,shop_id,product_kind,unit_code)
    references public.products(id,shop_id,kind,unit_code) on delete restrict,
  foreign key(shop_id,movement_id,movement_ledger_seq)
    references public.inventory_movements(shop_id,id,ledger_seq) on delete restrict,
  foreign key(shop_id,sale_line_id)
    references public.sale_lines(shop_id,id) on delete restrict,
  foreign key(shop_id,operation_id,shop_session_id,actor_user_id)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
  foreign key(shop_session_id,shop_id)
    references public.shop_sessions(id,shop_id) on delete restrict,
  foreign key(actor_user_id) references auth.users(id) on delete restrict,

  constraint inventory_cost_entries_exact_integer_ck check (
    quantity_numerator=trunc(quantity_numerator) and quantity_numerator<'Infinity'::numeric and quantity_numerator>'-Infinity'::numeric and
    quantity_denominator=trunc(quantity_denominator) and quantity_denominator>0 and quantity_denominator<'Infinity'::numeric and
    costed_quantity_numerator=trunc(costed_quantity_numerator) and costed_quantity_numerator<'Infinity'::numeric and costed_quantity_numerator>'-Infinity'::numeric and
    costed_quantity_denominator=trunc(costed_quantity_denominator) and costed_quantity_denominator>0 and costed_quantity_denominator<'Infinity'::numeric and
    uncosted_quantity_numerator=trunc(uncosted_quantity_numerator) and uncosted_quantity_numerator<'Infinity'::numeric and uncosted_quantity_numerator>'-Infinity'::numeric and
    uncosted_quantity_denominator=trunc(uncosted_quantity_denominator) and uncosted_quantity_denominator>0 and uncosted_quantity_denominator<'Infinity'::numeric and
    (value_minor_numerator is null or (value_minor_numerator=trunc(value_minor_numerator) and value_minor_numerator<'Infinity'::numeric and value_minor_numerator>'-Infinity'::numeric)) and
    (value_minor_denominator is null or (value_minor_denominator=trunc(value_minor_denominator) and value_minor_denominator>0 and value_minor_denominator<'Infinity'::numeric))
  ),
  constraint inventory_cost_entries_value_pair_ck check (
    (value_minor_numerator is null and value_minor_denominator is null) or
    (value_minor_numerator is not null and value_minor_denominator is not null)
  ),
  constraint inventory_cost_entries_quantity_conservation_ck check (
    quantity_numerator*costed_quantity_denominator*uncosted_quantity_denominator =
    costed_quantity_numerator*quantity_denominator*uncosted_quantity_denominator +
    uncosted_quantity_numerator*quantity_denominator*costed_quantity_denominator
  ),
  constraint inventory_cost_entries_quantity_direction_ck check (
    (quantity_numerator>0 and costed_quantity_numerator>=0 and uncosted_quantity_numerator>=0) or
    (quantity_numerator<0 and costed_quantity_numerator<=0 and uncosted_quantity_numerator<=0) or
    (quantity_numerator=0 and costed_quantity_numerator=0 and uncosted_quantity_numerator=0)
  ),
  constraint inventory_cost_entries_purpose_shape_ck check (
    (entry_purpose='inventory_movement' and activation_id is not null and movement_id is not null and
      movement_ledger_seq is not null and sale_line_id is null and source_kind='inventory_movement' and
      source_id=movement_id and quantity_numerator<>0) or
    (entry_purpose='cost_adjustment' and activation_id is not null and movement_id is null and
      movement_ledger_seq is null and sale_line_id is null and quantity_numerator=0 and
      costed_quantity_numerator=0 and uncosted_quantity_numerator=0 and source_kind='cost_adjustment' and
      source_id=operation_id) or
    (entry_purpose='sale_snapshot' and movement_id is null and movement_ledger_seq is null and
      activation_id is not null and sale_line_id is not null and source_kind='sale_line' and
      source_id=sale_line_id and quantity_numerator>0)
  ),
  constraint inventory_cost_entries_cost_state_shape_ck check (
    (cost_state='KNOWN' and value_minor_numerator is not null and
      uncosted_quantity_numerator=0 and
      (entry_purpose='cost_adjustment' or costed_quantity_numerator<>0)) or
    (cost_state='UNKNOWN' and value_minor_numerator is null and
      costed_quantity_numerator=0 and uncosted_quantity_numerator<>0) or
    (cost_state='PARTIAL' and value_minor_numerator is not null and
      costed_quantity_numerator<>0 and uncosted_quantity_numerator<>0)
  ),
  constraint inventory_cost_entries_value_direction_ck check (
    entry_purpose='cost_adjustment' or value_minor_numerator is null or
    (quantity_numerator>0 and value_minor_numerator>=0) or
    (quantity_numerator<0 and value_minor_numerator<=0)
  )
);
comment on table private.inventory_cost_entries is
  'Append-only exact cost movements, adjustments, and sale snapshots. The post-activation one-row-per-movement invariant is dormant until separately authorised activation and writer amendments.';

create function private.validate_inventory_cost_entry_provenance()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare
  source_movement public.inventory_movements%rowtype;
  source_line public.sale_lines%rowtype;
  source_sale public.sales%rowtype;
begin
  if new.entry_purpose='inventory_movement' then
    select m.* into source_movement
    from public.inventory_movements m
    where m.shop_id=new.shop_id and m.id=new.movement_id and m.ledger_seq=new.movement_ledger_seq;
    if not found or
      new.product_id is distinct from source_movement.product_id or
      new.product_kind is distinct from source_movement.product_kind or
      new.unit_code is distinct from source_movement.unit_code or
      new.operation_id is distinct from source_movement.operation_id or
      new.shop_session_id is distinct from source_movement.shop_session_id or
      new.actor_user_id is distinct from source_movement.actor_user_id or
      new.source_id is distinct from source_movement.id or
      new.quantity_numerator is distinct from source_movement.quantity_delta*new.quantity_denominator then
      raise exception 'inventory cost entry does not match its inventory movement source' using errcode='23514';
    end if;
  elsif new.entry_purpose='sale_snapshot' then
    select l.* into source_line
    from public.sale_lines l
    where l.shop_id=new.shop_id and l.id=new.sale_line_id;
    if not found then
      raise exception 'inventory cost snapshot has no source sale line' using errcode='23514';
    end if;
    select s.* into source_sale
    from public.sales s
    where s.shop_id=source_line.shop_id and s.id=source_line.sale_id;
    if not found or
      new.product_id is distinct from source_line.product_id or
      new.product_kind is distinct from source_line.product_kind or
      new.unit_code is distinct from source_line.unit_code or
      new.operation_id is distinct from source_sale.operation_id or
      new.shop_session_id is distinct from source_sale.shop_session_id or
      new.actor_user_id is distinct from source_sale.actor_user_id or
      new.source_id is distinct from source_line.id or
      new.quantity_numerator is distinct from source_line.quantity*new.quantity_denominator then
      raise exception 'inventory cost snapshot does not match its sale line and sale provenance' using errcode='23514';
    end if;
  elsif new.source_id is distinct from new.operation_id then
    raise exception 'cost adjustment source must be its authoritative operation' using errcode='23514';
  end if;
  return new;
end;
$function$;
revoke all on function private.validate_inventory_cost_entry_provenance() from public,anon,authenticated,service_role;
create trigger inventory_cost_entries_source_check
  before insert on private.inventory_cost_entries
  for each row execute function private.validate_inventory_cost_entry_provenance();

create unique index inventory_cost_entries_one_movement_uidx
  on private.inventory_cost_entries(shop_id,movement_id)
  where entry_purpose='inventory_movement';
create unique index inventory_cost_entries_sale_snapshot_version_uidx
  on private.inventory_cost_entries(shop_id,sale_line_id,calculation_contract_version)
  where entry_purpose='sale_snapshot';
create index inventory_cost_entries_product_recent_idx
  on private.inventory_cost_entries(shop_id,product_id,recorded_at desc,entry_id desc);

alter table private.inventory_costing_activations enable row level security;
alter table private.inventory_costing_activations force row level security;
alter table private.inventory_cost_entries enable row level security;
alter table private.inventory_cost_entries force row level security;

create policy inventory_costing_activations_owner_read
  on private.inventory_costing_activations for select to authenticated
  using (exists (
    select 1 from public.shop_memberships m
    where m.shop_id=inventory_costing_activations.shop_id
      and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null
  ));
create policy inventory_cost_entries_owner_read
  on private.inventory_cost_entries for select to authenticated
  using (exists (
    select 1 from public.shop_memberships m
    where m.shop_id=inventory_cost_entries.shop_id
      and m.user_id=(select auth.uid()) and m.role='owner' and m.revoked_at is null
  ));

create function private.reject_inventory_cost_record_mutation()
returns trigger language plpgsql set search_path=''
as $function$
begin
  raise exception 'inventory cost records are immutable' using errcode='23514';
end;
$function$;
revoke all on function private.reject_inventory_cost_record_mutation() from public,anon,authenticated,service_role;
create trigger inventory_costing_activations_immutable
  before update or delete on private.inventory_costing_activations
  for each row execute function private.reject_inventory_cost_record_mutation();
create trigger inventory_cost_entries_immutable
  before update or delete on private.inventory_cost_entries
  for each row execute function private.reject_inventory_cost_record_mutation();
create trigger inventory_costing_activations_no_truncate
  before truncate on private.inventory_costing_activations
  for each statement execute function private.reject_inventory_truncate();
create trigger inventory_cost_entries_no_truncate
  before truncate on private.inventory_cost_entries
  for each statement execute function private.reject_inventory_truncate();

revoke all on table private.inventory_costing_activations,private.inventory_cost_entries
  from public,anon,authenticated,service_role;
-- Authenticated reads are scoped by forced RLS to active Owner memberships. No mutation rights
-- are granted. private is not in the PostgREST exposed-schema list and no RPC is added here.
grant select on table private.inventory_costing_activations,private.inventory_cost_entries to authenticated;

commit;
