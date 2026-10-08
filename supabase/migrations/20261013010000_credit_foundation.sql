begin;

alter table public.shop_memberships add constraint shop_membership_provenance_key unique (id,shop_id,user_id);

-- Sprint 9.2: versioned policy, customer override and immutable legacy ledger.
-- All monetary authority is bigint cents; public boundaries use decimal text.
create table public.credit_policies (
  shop_id uuid not null references public.shops(id) on delete restrict,
  version_no integer not null check (version_no > 0),
  request_id uuid not null,
  default_limit_cents bigint not null check (default_limit_cents >= 0),
  recorded_by uuid not null references auth.users(id) on delete restrict,
  recorded_membership_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (shop_id, version_no),
  unique (shop_id, request_id),
  foreign key (recorded_membership_id,shop_id,recorded_by) references public.shop_memberships(id,shop_id,user_id) on delete restrict
);

create table public.customer_credit_limits (
  shop_id uuid not null,
  customer_id uuid not null,
  version_no integer not null check (version_no > 0),
  request_id uuid not null,
  limit_cents bigint not null check (limit_cents >= 0),
  recorded_by uuid not null references auth.users(id) on delete restrict,
  recorded_membership_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (shop_id, customer_id, version_no),
  unique (shop_id, customer_id, request_id),
  foreign key (shop_id, customer_id) references public.customers(shop_id, id) on delete restrict,
  foreign key (recorded_membership_id,shop_id,recorded_by) references public.shop_memberships(id,shop_id,user_id) on delete restrict
);

create table public.credit_obligations (
  id uuid not null,
  shop_id uuid not null,
  customer_id uuid not null,
  ledger_seq bigint not null check (ledger_seq > 0),
  source text not null check (source in ('legacy', 'sale')),
  ageing_basis text not null check (ageing_basis in ('legacy_known_date', 'legacy_cutover_due_date', 'sale_issue')),
  original_cents bigint not null check (original_cents > 0),
  issued_on date,
  due_on date not null,
  legacy_balance_id uuid,
  recorded_by uuid not null references auth.users(id) on delete restrict,
  recorded_membership_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (shop_id, id),
  unique (shop_id, customer_id, ledger_seq),
  unique (shop_id, legacy_balance_id),
  foreign key (shop_id, customer_id) references public.customers(shop_id, id) on delete restrict,
  foreign key (recorded_membership_id,shop_id,recorded_by) references public.shop_memberships(id,shop_id,user_id) on delete restrict,
  check (
    (source = 'legacy' and legacy_balance_id is not null and ageing_basis in ('legacy_known_date','legacy_cutover_due_date'))
    or (source = 'sale' and legacy_balance_id is null and ageing_basis = 'sale_issue' and issued_on is not null)
  ),
  check (
    (ageing_basis = 'legacy_known_date' and issued_on is not null and due_on = issued_on + 90)
    or (ageing_basis = 'legacy_cutover_due_date' and issued_on is null)
    or (ageing_basis = 'sale_issue' and due_on >= issued_on)
  )
);
create index credit_obligations_customer_idx on public.credit_obligations(shop_id,customer_id,ledger_seq);

create function private.guard_credit_fact_insert() returns trigger
language plpgsql security definer set search_path=''
as $function$
declare expected text;
begin
  if tg_op <> 'INSERT' then raise exception 'credit facts are immutable' using errcode='23514'; end if;
  if tg_table_name = 'credit_policies' then
    expected := new.shop_id::text || ':' || new.request_id::text;
    if current_setting('avyl.credit_policy_write',true) is distinct from expected then raise exception 'credit policy insert requires trusted RPC' using errcode='42501'; end if;
  elsif tg_table_name = 'customer_credit_limits' then
    expected := new.shop_id::text || ':' || new.customer_id::text || ':' || new.request_id::text;
    if current_setting('avyl.customer_credit_limit_write',true) is distinct from expected then raise exception 'customer credit limit insert requires trusted RPC' using errcode='42501'; end if;
  elsif tg_table_name = 'credit_obligations' then
    expected := new.shop_id::text || ':' || new.customer_id::text || ':' || new.legacy_balance_id::text;
    if new.source <> 'legacy' or current_setting('avyl.legacy_credit_write',true) is distinct from expected then raise exception 'legacy obligation insert requires trusted RPC' using errcode='42501'; end if;
  end if;
  return new;
end $function$;

create trigger credit_policies_guard before insert or update or delete on public.credit_policies for each row execute function private.guard_credit_fact_insert();
create trigger customer_credit_limits_guard before insert or update or delete on public.customer_credit_limits for each row execute function private.guard_credit_fact_insert();
create trigger credit_obligations_guard before insert or update or delete on public.credit_obligations for each row execute function private.guard_credit_fact_insert();

create function private.reject_credit_truncate() returns trigger language plpgsql set search_path=''
as $function$ begin raise exception 'credit facts cannot be truncated' using errcode='23514'; end $function$;
create trigger credit_policies_no_truncate before truncate on public.credit_policies for each statement execute function private.reject_credit_truncate();
create trigger customer_credit_limits_no_truncate before truncate on public.customer_credit_limits for each statement execute function private.reject_credit_truncate();
create trigger credit_obligations_no_truncate before truncate on public.credit_obligations for each statement execute function private.reject_credit_truncate();

alter table public.credit_policies enable row level security;
alter table public.credit_policies force row level security;
alter table public.customer_credit_limits enable row level security;
alter table public.customer_credit_limits force row level security;
alter table public.credit_obligations enable row level security;
alter table public.credit_obligations force row level security;
revoke all on public.credit_policies,public.customer_credit_limits,public.credit_obligations from public,anon,authenticated,service_role;

commit;
