begin;

create extension if not exists pgcrypto with schema extensions;

create table public.customers (
  shop_id uuid not null references public.shops(id) on delete restrict,
  id uuid not null,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  primary key (shop_id,id), unique(shop_id,id,created_by)
);

create table public.customer_profile_versions (
  shop_id uuid not null, customer_id uuid not null, version_no integer not null check(version_no>0),
  name text not null check(length(btrim(name)) between 1 and 100),
  surname text not null check(length(btrim(surname)) between 1 and 100),
  phone_e164 text not null check(phone_e164 ~ '^[+][1-9][0-9]{7,14}$'),
  recorded_by uuid not null references auth.users(id) on delete restrict,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,customer_id,version_no),
  foreign key(shop_id,customer_id) references public.customers(shop_id,id) on delete restrict
);

create table private.customer_identity_versions (
  shop_id uuid not null, customer_id uuid not null, version_no integer not null check(version_no>0),
  id_ciphertext bytea not null, encryption_key_version smallint not null check(encryption_key_version>0),
  blind_index bytea not null, blind_key_version smallint not null check(blind_key_version>0),
  verification_method text not null check(verification_method='physical_id_inspected'),
  verified_by uuid not null references auth.users(id) on delete restrict,
  verified_at timestamptz not null,
  recorded_by uuid not null references auth.users(id) on delete restrict,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,customer_id,version_no),
  foreign key(shop_id,customer_id) references public.customers(shop_id,id) on delete restrict
);

create table private.customer_identity_reservations (
  shop_id uuid not null references public.shops(id) on delete restrict,
  blind_index bytea not null, blind_key_version smallint not null check(blind_key_version>0),
  customer_id uuid not null, first_reserved_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,blind_index),
  foreign key(shop_id,customer_id) references public.customers(shop_id,id) on delete restrict
);

create table private.customer_identity_reveal_audit (
  id bigint generated always as identity primary key,
  shop_id uuid not null references public.shops(id) on delete restrict,
  customer_id uuid, actor_user_id uuid not null references auth.users(id) on delete restrict,
  actor_role public.shop_role not null, revealed_at timestamptz not null default clock_timestamp(),
  reveal_context text not null check(reveal_context in ('repayment','identity_confirmation','owner_review')),
  outcome text not null check(outcome in ('allowed','denied'))
);
create index customer_identity_reveal_audit_shop_recent_idx on private.customer_identity_reveal_audit(shop_id,revealed_at desc);

create function private.reject_customer_mutation() returns trigger language plpgsql security definer set search_path=''
as $f$ begin raise exception 'customer history is append-only' using errcode='23514'; end $f$;
create function private.guard_customer_insert() returns trigger language plpgsql security definer set search_path=''
as $f$ begin
 if current_setting('avyl.customer_write',true) is distinct from 'trusted:'||new.shop_id::text||':'||new.id::text then raise exception 'customer requires trusted registration' using errcode='42501'; end if;
 return new;
end $f$;
create function private.guard_customer_profile_insert() returns trigger language plpgsql security definer set search_path=''
as $f$ begin
 if tg_op<>'INSERT' or current_setting('avyl.customer_write',true) is distinct from 'trusted:'||new.shop_id::text||':'||new.customer_id::text then raise exception 'customer profile requires trusted registration' using errcode='42501'; end if;
 return new;
end $f$;
create function private.guard_identity_insert() returns trigger language plpgsql security definer set search_path=''
as $f$ begin
 if tg_op<>'INSERT' or current_setting('avyl.customer_write',true) is distinct from 'trusted:'||new.shop_id::text||':'||new.customer_id::text then raise exception 'customer identity requires trusted registration' using errcode='42501'; end if;
 return new;
end $f$;
create function private.reject_customer_truncate() returns trigger language plpgsql security definer set search_path=''
as $f$ begin raise exception 'customer history cannot be truncated' using errcode='23514'; end $f$;

create trigger customers_insert_guard before insert on public.customers for each row execute function private.guard_customer_insert();
create trigger customers_immutable before update or delete on public.customers for each row execute function private.reject_customer_mutation();
create trigger customer_profiles_insert_guard before insert on public.customer_profile_versions for each row execute function private.guard_customer_profile_insert();
create trigger customer_profiles_immutable before update or delete on public.customer_profile_versions for each row execute function private.reject_customer_mutation();
create trigger identity_versions_insert_guard before insert on private.customer_identity_versions for each row execute function private.guard_identity_insert();
create trigger identity_versions_immutable before update or delete on private.customer_identity_versions for each row execute function private.reject_customer_mutation();
create trigger identity_reservations_immutable before update or delete on private.customer_identity_reservations for each row execute function private.reject_customer_mutation();
create trigger reveal_audit_immutable before update or delete on private.customer_identity_reveal_audit for each row execute function private.reject_customer_mutation();
create trigger customers_no_truncate before truncate on public.customers for each statement execute function private.reject_customer_truncate();
create trigger profiles_no_truncate before truncate on public.customer_profile_versions for each statement execute function private.reject_customer_truncate();
create trigger identities_no_truncate before truncate on private.customer_identity_versions for each statement execute function private.reject_customer_truncate();
create trigger reservations_no_truncate before truncate on private.customer_identity_reservations for each statement execute function private.reject_customer_truncate();
create trigger reveal_audit_no_truncate before truncate on private.customer_identity_reveal_audit for each statement execute function private.reject_customer_truncate();

alter table public.customers enable row level security;
alter table public.customer_profile_versions enable row level security;
alter table private.customer_identity_versions enable row level security;
alter table private.customer_identity_reservations enable row level security;
alter table private.customer_identity_reveal_audit enable row level security;
revoke all on public.customers,public.customer_profile_versions from public,anon,authenticated,service_role;
revoke all on private.customer_identity_versions,private.customer_identity_reservations,private.customer_identity_reveal_audit from public,anon,authenticated,service_role;
grant all on public.customers,public.customer_profile_versions to postgres;
grant all on private.customer_identity_versions,private.customer_identity_reservations,private.customer_identity_reveal_audit to postgres;

commit;
