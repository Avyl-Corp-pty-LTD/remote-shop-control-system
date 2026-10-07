begin;

-- The operation registry owns operation-name syntax. Preserve its existing
-- multi-segment support while allowing underscores consistently in segments.
alter table public.operation_types drop constraint operation_types_code_check;
alter table public.operation_types add constraint operation_types_code_check
  check (code ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$') not valid;
alter table public.operation_types validate constraint operation_types_code_check;

-- Sprint 8 facts are append-only. Counts and opening floats are basis anchors,
-- never movements; only these three physical custody changes enter the ledger.
alter table public.sales add constraint sales_cash_provenance_unique
  unique(shop_id,id,operation_id,shop_session_id,actor_user_id,total_cents);
alter table public.sales add constraint sales_cash_relation_unique
  unique(shop_id,id,operation_id,shop_session_id,actor_user_id);
alter table public.purchases add constraint purchases_shop_id_unique unique(shop_id,id);
alter table public.shop_session_state_history add constraint session_history_closing_key_unique unique(session_id,shop_id,seq,to_state);
create function private.valid_banking_weekdays(days smallint[]) returns boolean
language sql immutable set search_path='' as $function$
 select cardinality(days)>0 and array_position(days,null) is null
   and not exists(select 1 from unnest(days) d where d<0 or d>6)
   and cardinality(days)=(select count(distinct d) from unnest(days) d)
$function$;

create table public.sale_payments (
  id uuid not null, shop_id uuid not null, sale_id uuid not null,
  method text not null check(method in ('cash','card')),
  amount_cents bigint not null check(amount_cents>0), terminal_approved boolean,
  operation_id uuid not null, shop_session_id uuid not null, actor_user_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,id), unique(shop_id,sale_id,method),
  unique(shop_id,id,operation_id,shop_session_id,actor_user_id,method,amount_cents),
  foreign key(shop_id,sale_id,operation_id,shop_session_id,actor_user_id) references public.sales(shop_id,id,operation_id,shop_session_id,actor_user_id) on delete restrict,
  foreign key(shop_id,operation_id,shop_session_id,actor_user_id) references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
  check((method='cash' and terminal_approved is null) or (method='card' and terminal_approved is true))
);

create table public.expense_categories (
  code text primary key check(code in ('purchase_payment','purchase_transport','utilities','repairs_maintenance','supplies','bank_charges','other')),
  label text not null, is_operating_expense boolean not null, requires_purchase boolean not null
);
insert into public.expense_categories values
 ('purchase_payment','Purchase payment',false,true),('purchase_transport','Purchase transport',true,false),
 ('utilities','Utilities',true,false),('repairs_maintenance','Repairs and maintenance',true,false),
 ('supplies','Supplies',true,false),('bank_charges','Bank charges',true,false),('other','Other',true,false);

create table public.cash_policies (
 id uuid not null, shop_id uuid not null references public.shops(id) on delete restrict,
 version_number integer not null check(version_number>0), petty_cash_target_cents bigint not null check(petty_cash_target_cents>=0),
 banking_weekdays smallint[] not null, created_by uuid not null references auth.users(id) on delete restrict,
 recorded_at timestamptz not null default clock_timestamp(), primary key(shop_id,id), unique(shop_id,version_number),
 unique(shop_id,id,petty_cash_target_cents),
 check(private.valid_banking_weekdays(banking_weekdays))
);

create table public.expenses (
 id uuid not null, shop_id uuid not null, operation_id uuid not null, shop_session_id uuid not null,
 actor_user_id uuid not null references auth.users(id) on delete restrict, category_code text not null references public.expense_categories(code) on delete restrict,
 description text not null check(length(description) between 1 and 200), amount_cents bigint not null check(amount_cents>0),
 payment_source text not null check(payment_source in ('till_cash','non_till')), purchase_id uuid,
 recorded_at timestamptz not null default clock_timestamp(), primary key(shop_id,id), unique(shop_id,operation_id),
 unique(shop_id,id,operation_id,shop_session_id,actor_user_id,amount_cents,payment_source),
 foreign key(shop_id,operation_id,shop_session_id,actor_user_id) references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
 foreign key(shop_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict,
 foreign key(shop_id,purchase_id) references public.purchases(shop_id,id) on delete restrict,
 check((category_code='purchase_payment' and purchase_id is not null) or category_code<>'purchase_payment')
);
create unique index expenses_one_purchase_payment_uidx on public.expenses(shop_id,purchase_id) where category_code='purchase_payment';

create table public.bank_deposits (
 id uuid not null, shop_id uuid not null, operation_id uuid not null, shop_session_id uuid not null,
 actor_user_id uuid not null references auth.users(id) on delete restrict, amount_cents bigint not null check(amount_cents>0),
 banked_on date not null, policy_id uuid not null, available_before_cents bigint not null,
 petty_cash_target_cents bigint not null check(petty_cash_target_cents>=0), expected_deposit_cents bigint not null check(expected_deposit_cents>=0),
 variance_cents bigint not null, recorded_at timestamptz not null default clock_timestamp(), primary key(shop_id,id), unique(shop_id,operation_id),
 unique(shop_id,id,operation_id,shop_session_id,actor_user_id,amount_cents),
 foreign key(shop_id,operation_id,shop_session_id,actor_user_id) references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
 foreign key(shop_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict,
 foreign key(shop_id,policy_id,petty_cash_target_cents) references public.cash_policies(shop_id,id,petty_cash_target_cents) on delete restrict,
 check(expected_deposit_cents::numeric=greatest(available_before_cents::numeric-petty_cash_target_cents::numeric,0)),
 check(variance_cents::numeric=amount_cents::numeric-expected_deposit_cents::numeric)
);

create table public.cash_counts (
 id uuid not null, shop_id uuid not null, operation_id uuid not null, shop_session_id uuid not null,
 actor_user_id uuid not null references auth.users(id) on delete restrict, closing_attempt_seq integer not null,
 closing_state public.shop_session_state not null default 'closing' check(closing_state='closing'),
 basis_cents bigint not null, basis_source text not null check(basis_source in ('opening_float','prior_count','carried_uncounted')),
 movement_watermark bigint not null, movement_net_cents bigint not null, expected_cents bigint not null,
 counted_cents bigint not null check(counted_cents>=0), variance_cents bigint not null, supersedes_count_id uuid,
 recorded_at timestamptz not null default clock_timestamp(), primary key(shop_id,id), unique(shop_id,operation_id),
 unique(shop_id,id,shop_session_id,closing_attempt_seq),
 foreign key(shop_id,operation_id,shop_session_id,actor_user_id) references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
 foreign key(shop_session_id,shop_id,closing_attempt_seq,closing_state) references public.shop_session_state_history(session_id,shop_id,seq,to_state) on delete restrict,
 foreign key(shop_id,supersedes_count_id,shop_session_id,closing_attempt_seq) references public.cash_counts(shop_id,id,shop_session_id,closing_attempt_seq) on delete restrict,
 check(variance_cents::numeric=counted_cents::numeric-expected_cents::numeric),
 check(expected_cents::numeric=basis_cents::numeric+movement_net_cents::numeric)
);
create unique index cash_counts_one_successor_uidx on public.cash_counts(shop_id,supersedes_count_id) where supersedes_count_id is not null;
create unique index cash_counts_one_root_uidx on public.cash_counts(shop_id,shop_session_id,closing_attempt_seq) where supersedes_count_id is null;

create table public.cash_opening_floats (
 id uuid not null, shop_id uuid not null references public.shops(id) on delete restrict, shop_session_id uuid not null,
 amount_cents bigint not null check(amount_cents>=0), actor_user_id uuid not null references auth.users(id) on delete restrict,
 recorded_at timestamptz not null default clock_timestamp(), primary key(shop_id,id), unique(shop_id),
 foreign key(shop_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict
);

create table public.cash_movements (
 ledger_seq bigint generated always as identity unique, id uuid not null default gen_random_uuid(),
 shop_id uuid not null, operation_id uuid not null, shop_session_id uuid not null,
 actor_user_id uuid not null references auth.users(id) on delete restrict,
 movement_type text not null check(movement_type in ('cash_sale','cash_expense','bank_deposit')),
 sale_payment_method text generated always as ('cash') stored,
 expense_payment_source text generated always as ('till_cash') stored,
 amount_cents bigint not null check(amount_cents>0), direction text not null check(direction in ('in','out')),
 delta_cents bigint generated always as (case when direction='in' then amount_cents else -amount_cents end) stored,
 sale_payment_id uuid, expense_id uuid, bank_deposit_id uuid,
 recorded_at timestamptz not null default clock_timestamp(), primary key(shop_id,id),
 check(num_nonnulls(sale_payment_id,expense_id,bank_deposit_id)=1),
 check((movement_type='cash_sale' and direction='in' and sale_payment_id is not null) or
       (movement_type in ('cash_expense','bank_deposit') and direction='out' and ((movement_type='cash_expense' and expense_id is not null) or (movement_type='bank_deposit' and bank_deposit_id is not null)))),
 foreign key(shop_id,operation_id,shop_session_id,actor_user_id) references public.operations(shop_id,operation_id,shop_session_id,actor_user_id) on delete restrict,
 foreign key(shop_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict,
 foreign key(shop_id,sale_payment_id,operation_id,shop_session_id,actor_user_id,sale_payment_method,amount_cents) references public.sale_payments(shop_id,id,operation_id,shop_session_id,actor_user_id,method,amount_cents) on delete restrict,
 foreign key(shop_id,expense_id,operation_id,shop_session_id,actor_user_id,amount_cents,expense_payment_source) references public.expenses(shop_id,id,operation_id,shop_session_id,actor_user_id,amount_cents,payment_source) on delete restrict,
 foreign key(shop_id,bank_deposit_id,operation_id,shop_session_id,actor_user_id,amount_cents) references public.bank_deposits(shop_id,id,operation_id,shop_session_id,actor_user_id,amount_cents) on delete restrict
);
create unique index cash_movement_sale_uidx on public.cash_movements(shop_id,sale_payment_id) where sale_payment_id is not null;
create unique index cash_movement_expense_uidx on public.cash_movements(shop_id,expense_id) where expense_id is not null;
create unique index cash_movement_deposit_uidx on public.cash_movements(shop_id,bank_deposit_id) where bank_deposit_id is not null;
create index cash_movements_session_seq_idx on public.cash_movements(shop_id,shop_session_id,ledger_seq);
create index cash_movements_operation_idx on public.cash_movements(shop_id,operation_id);

create function private.reject_cash_fact_mutation() returns trigger language plpgsql security definer set search_path=''
as $function$ begin raise exception 'cash facts are immutable' using errcode='23514'; end $function$;
create function private.reject_cash_truncate() returns trigger language plpgsql security definer set search_path=''
as $function$ begin raise exception 'cash facts are immutable' using errcode='23514'; end $function$;
create function private.reject_cash_configuration_mutation() returns trigger language plpgsql security definer set search_path=''
as $function$ begin raise exception 'cash configuration history is immutable' using errcode='23514'; end $function$;
create trigger cash_policies_no_truncate before truncate on public.cash_policies for each statement execute function private.reject_cash_truncate();
create trigger expense_categories_no_truncate before truncate on public.expense_categories for each statement execute function private.reject_cash_truncate();
create trigger cash_policies_immutable before update or delete on public.cash_policies for each row execute function private.reject_cash_configuration_mutation();
create trigger expense_categories_immutable before insert or update or delete on public.expense_categories for each row execute function private.reject_cash_configuration_mutation();

do $block$
declare t text;
begin
 foreach t in array array['sale_payments','expenses','bank_deposits','cash_counts','cash_opening_floats','cash_movements'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('create trigger %I before update or delete on public.%I for each row execute function private.reject_cash_fact_mutation()',t||'_immutable',t);
  execute format('create trigger %I before truncate on public.%I for each statement execute function private.reject_cash_truncate()',t||'_no_truncate',t);
  execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
  execute format('grant select on public.%I to service_role',t);
 end loop;
end $block$;
alter table public.cash_policies enable row level security;
alter table public.expense_categories enable row level security;
revoke all on public.cash_policies,public.expense_categories from public,anon,authenticated,service_role;
grant select on public.cash_policies,public.expense_categories to service_role;
revoke all on function private.reject_cash_fact_mutation(),private.reject_cash_truncate(),private.reject_cash_configuration_mutation() from public,anon,authenticated;

commit;
