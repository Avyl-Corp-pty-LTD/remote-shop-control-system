begin;

-- Sprint 11.4b A: immutable physical count evidence and reconciliation provenance.
-- Canonical writers and the activation gate are introduced by the following migrations.
insert into public.operation_types(code,min_payload_version,max_payload_version) values
  ('stock.count_submit',1,1),
  ('stock.reconciliation_decide',1,1);

alter table public.shop_memberships add constraint shop_memberships_shop_id_unique unique (shop_id, id);
alter table public.shop_session_state_history add constraint shop_session_history_identity_unique
  unique (id, session_id, shop_id, seq, to_state);
alter table public.shop_session_state_history add constraint shop_session_history_shop_sequence_unique
  unique (session_id, shop_id, seq);

create table public.stock_count_regime_activations (
  shop_id uuid primary key references public.shops(id) on delete restrict,
  boundary_session_id uuid,
  boundary_history_seq integer,
  activated_by uuid not null references auth.users(id) on delete restrict,
  activated_at timestamptz not null default clock_timestamp(),
  constraint stock_count_activation_boundary_pair check
    ((boundary_session_id is null) = (boundary_history_seq is null)),
  foreign key (boundary_session_id, shop_id) references public.shop_sessions(id, shop_id) on delete restrict,
  foreign key (boundary_session_id, boundary_history_seq)
    references public.shop_session_state_history(session_id, seq) on delete restrict
);

create table public.stock_counts (
  id uuid not null,
  shop_id uuid not null references public.shops(id) on delete restrict,
  shop_session_id uuid not null,
  closing_attempt_seq integer not null check (closing_attempt_seq > 0),
  closing_history_id uuid not null,
  closing_to_state public.shop_session_state not null default 'closing' check (closing_to_state = 'closing'),
  operation_id uuid not null,
  shop_count_ordinal bigint not null check (shop_count_ordinal > 0),
  visibility_generation bigint not null check (visibility_generation > 0),
  blind_context_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  actor_membership_id uuid not null,
  device_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  validity text not null default 'valid' check (validity in ('valid','invalidated')),
  primary key (shop_id, id),
  unique (shop_id, operation_id),
  unique (shop_id, shop_count_ordinal),
  unique (shop_id, shop_session_id, closing_attempt_seq),
  unique (shop_id, id, shop_session_id, closing_attempt_seq),
  foreign key (shop_session_id, shop_id) references public.shop_sessions(id, shop_id) on delete restrict,
  foreign key (closing_history_id, shop_session_id, shop_id, closing_attempt_seq, closing_to_state)
    references public.shop_session_state_history(id, session_id, shop_id, seq, to_state) on delete restrict,
  foreign key (shop_id, device_id) references public.devices(shop_id, id) on delete restrict,
  foreign key (shop_id, operation_id, shop_session_id, actor_user_id)
    references public.operations(shop_id, operation_id, shop_session_id, actor_user_id) on delete restrict,
  foreign key (shop_id, actor_membership_id) references public.shop_memberships(shop_id, id) on delete restrict
);
create index stock_counts_product_order_idx on public.stock_counts(shop_id, shop_count_ordinal desc);

create table public.stock_count_lines (
  shop_id uuid not null,
  count_id uuid not null,
  product_id uuid not null,
  unit_code text not null references public.units(code) on update restrict on delete restrict,
  expected_quantity numeric(14,3) not null,
  counted_quantity numeric(14,3) not null check (counted_quantity >= 0),
  entry_marker text not null check (entry_marker in ('entered','zero_confirmed')),
  difference numeric(14,3) generated always as (counted_quantity - expected_quantity) stored,
  is_decidable boolean generated always as (counted_quantity <> expected_quantity) stored,
  primary key (shop_id, count_id, product_id),
  unique (shop_id, count_id, product_id, unit_code, difference, is_decidable),
  foreign key (shop_id, count_id) references public.stock_counts(shop_id, id) on delete restrict,
  foreign key (product_id, shop_id) references public.products(id, shop_id) on delete restrict,
  check ((entry_marker = 'zero_confirmed' and counted_quantity = 0)
      or (entry_marker = 'entered' and counted_quantity > 0))
);
create index stock_count_lines_product_idx on public.stock_count_lines(shop_id, product_id, count_id);

create table public.stock_count_scope_exclusions (
  shop_id uuid not null,
  count_id uuid not null,
  product_id uuid not null,
  exclusion_reason text not null check (exclusion_reason in ('not_initialized','inactive_zero_expected')),
  evaluated_expected_quantity numeric(14,3) not null,
  primary key (shop_id, count_id, product_id),
  foreign key (shop_id, count_id) references public.stock_counts(shop_id, id) on delete restrict,
  foreign key (product_id, shop_id) references public.products(id, shop_id) on delete restrict,
  check ((exclusion_reason = 'not_initialized' and evaluated_expected_quantity = 0)
      or (exclusion_reason = 'inactive_zero_expected' and evaluated_expected_quantity = 0))
);

create table public.stock_reconciliation_decisions (
  shop_id uuid not null references public.shops(id) on delete restrict,
  id uuid not null,
  count_id uuid not null,
  operation_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  actor_membership_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (shop_id, id),
  unique (shop_id, operation_id),
  foreign key (shop_id, count_id) references public.stock_counts(shop_id, id) on delete restrict,
  foreign key (shop_id, actor_membership_id) references public.shop_memberships(shop_id, id) on delete restrict,
  foreign key (shop_id, operation_id) references public.operations(shop_id, operation_id) on delete restrict
);

create table public.stock_reconciliation_decision_lines (
  shop_id uuid not null,
  id uuid not null,
  decision_id uuid not null,
  count_id uuid not null,
  product_id uuid not null,
  unit_code text not null,
  difference numeric(14,3) not null,
  is_decidable boolean not null default true check (is_decidable),
  decision text not null check (decision in ('approve','reject')),
  approved_delta numeric(14,3),
  reason_code text not null check (reason_code in ('count_confirmed','not_adjusted','other_recorded_stock')),
  primary key (shop_id, id),
  unique (shop_id, decision_id, product_id),
  unique (shop_id, id, product_id, unit_code, approved_delta),
  foreign key (shop_id, decision_id) references public.stock_reconciliation_decisions(shop_id, id) on delete restrict,
  foreign key (shop_id, count_id, product_id, unit_code, difference, is_decidable)
    references public.stock_count_lines(shop_id, count_id, product_id, unit_code, difference, is_decidable) on delete restrict,
  check ((decision = 'approve' and approved_delta = difference and approved_delta <> 0)
      or (decision = 'reject' and approved_delta is null))
);

alter table public.inventory_movements drop constraint inventory_movements_movement_type_check;
alter table public.inventory_movements add constraint inventory_movements_movement_type_check
  check (movement_type in ('opening_balance','receipt','conversion_output','sale','conversion_input','write_off','count_adjustment'));
alter table public.inventory_movements drop constraint inventory_movements_one_source;
alter table public.inventory_movements add column reconciliation_line_id uuid;
alter table public.inventory_movements add constraint inventory_movements_one_source
  check (num_nonnulls(sale_line_id,receipt_line_id,conversion_line_id,write_off_line_id,opening_line_id,reconciliation_line_id)=1);
alter table public.inventory_movements drop constraint inventory_movements_sign;
alter table public.inventory_movements add constraint inventory_movements_sign check (
  (movement_type in ('opening_balance','receipt','conversion_output') and quantity_delta > 0)
  or (movement_type in ('sale','conversion_input','write_off') and quantity_delta < 0)
  or (movement_type = 'count_adjustment' and quantity_delta <> 0)
);
alter table public.inventory_movements drop constraint inventory_movements_check;
alter table public.inventory_movements add constraint inventory_movements_check check(
  (movement_type='sale' and sale_line_id is not null) or
  (movement_type='receipt' and receipt_line_id is not null) or
  (movement_type in ('conversion_input','conversion_output') and conversion_line_id is not null) or
  (movement_type='write_off' and write_off_line_id is not null) or
  (movement_type='opening_balance' and opening_line_id is not null) or
  (movement_type='count_adjustment' and reconciliation_line_id is not null)
);
alter table public.inventory_movements add constraint inventory_movements_reconciliation_source_check
  check ((movement_type = 'count_adjustment' and reconciliation_line_id is not null)
      or (movement_type <> 'count_adjustment' and reconciliation_line_id is null));
alter table public.inventory_movements add constraint inventory_movements_adjustment_source_fkey
  foreign key (shop_id, reconciliation_line_id, product_id, unit_code, quantity_delta)
  references public.stock_reconciliation_decision_lines(shop_id, id, product_id, unit_code, approved_delta)
  on delete restrict;
create unique index inventory_movement_reconciliation_source_uidx
  on public.inventory_movements(shop_id, reconciliation_line_id) where reconciliation_line_id is not null;

create function private.guard_stock_count_evidence()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_op <> 'INSERT' or current_setting('avyl.stock_count_write', true) is distinct from 'trusted' then
    raise exception 'stock count evidence is immutable and trusted-writer controlled' using errcode='42501';
  end if;
  return new;
end;
$function$;
create trigger stock_counts_immutable before insert or update or delete on public.stock_counts
  for each row execute function private.guard_stock_count_evidence();
create trigger stock_count_lines_immutable before insert or update or delete on public.stock_count_lines
  for each row execute function private.guard_stock_count_evidence();
create trigger stock_count_exclusions_immutable before insert or update or delete on public.stock_count_scope_exclusions
  for each row execute function private.guard_stock_count_evidence();
create trigger stock_decisions_immutable before insert or update or delete on public.stock_reconciliation_decisions
  for each row execute function private.guard_stock_count_evidence();
create trigger stock_decision_lines_immutable before insert or update or delete on public.stock_reconciliation_decision_lines
  for each row execute function private.guard_stock_count_evidence();
create trigger stock_count_activation_immutable before insert or update or delete on public.stock_count_regime_activations
  for each row execute function private.guard_stock_count_evidence();

create function private.reject_stock_count_truncate()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin raise exception 'stock count evidence cannot be truncated' using errcode='23514'; end;
$function$;
create trigger stock_counts_no_truncate before truncate on public.stock_counts for each statement execute function private.reject_stock_count_truncate();
create trigger stock_count_lines_no_truncate before truncate on public.stock_count_lines for each statement execute function private.reject_stock_count_truncate();
create trigger stock_count_exclusions_no_truncate before truncate on public.stock_count_scope_exclusions for each statement execute function private.reject_stock_count_truncate();
create trigger stock_decisions_no_truncate before truncate on public.stock_reconciliation_decisions for each statement execute function private.reject_stock_count_truncate();
create trigger stock_decision_lines_no_truncate before truncate on public.stock_reconciliation_decision_lines for each statement execute function private.reject_stock_count_truncate();

create function private.assert_count_adjustment_link(target_shop uuid, target_line uuid)
returns void language plpgsql security definer set search_path = '' as $function$
declare
  line_row public.stock_reconciliation_decision_lines;
  movement_count bigint;
begin
  select d.* into line_row from public.stock_reconciliation_decision_lines d
    where d.shop_id = target_shop and d.id = target_line;
  if not found then return; end if;
  select count(*) into movement_count from public.inventory_movements m
    where m.shop_id = target_shop and m.reconciliation_line_id = target_line;
  if line_row.decision = 'approve' and movement_count <> 1 then
    raise exception 'approved_count_adjustment_missing' using errcode='23514';
  end if;
  if line_row.decision = 'reject' and movement_count <> 0 then
    raise exception 'rejected_count_adjustment_present' using errcode='23514';
  end if;
end;
$function$;
create function private.check_count_adjustment_link()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_table_name = 'stock_reconciliation_decision_lines' then
    perform private.assert_count_adjustment_link(new.shop_id, new.id);
  elsif tg_op = 'INSERT' then
    perform private.assert_count_adjustment_link(new.shop_id, new.reconciliation_line_id);
  else
    perform private.assert_count_adjustment_link(old.shop_id, old.reconciliation_line_id);
  end if;
  return null;
end;
$function$;
create constraint trigger stock_decision_adjustment_commit_check
  after insert on public.stock_reconciliation_decision_lines deferrable initially deferred
  for each row execute function private.check_count_adjustment_link();
create constraint trigger stock_movement_adjustment_commit_check
  after insert on public.inventory_movements deferrable initially deferred
  for each row when (new.movement_type = 'count_adjustment')
  execute function private.check_count_adjustment_link();
create trigger stock_count_activations_no_truncate before truncate on public.stock_count_regime_activations for each statement execute function private.reject_stock_count_truncate();

alter table public.stock_count_regime_activations enable row level security;
alter table public.stock_counts enable row level security;
alter table public.stock_count_lines enable row level security;
alter table public.stock_count_scope_exclusions enable row level security;
alter table public.stock_reconciliation_decisions enable row level security;
alter table public.stock_reconciliation_decision_lines enable row level security;
revoke all on public.stock_count_regime_activations, public.stock_counts, public.stock_count_lines,
  public.stock_count_scope_exclusions, public.stock_reconciliation_decisions,
  public.stock_reconciliation_decision_lines from public, anon, authenticated, service_role;
revoke all on function private.guard_stock_count_evidence(), private.reject_stock_count_truncate(),
  private.assert_count_adjustment_link(uuid, uuid), private.check_count_adjustment_link() from public, anon, authenticated;

commit;
