begin;

create type public.shop_role as enum ('owner', 'worker');

create table public.shops (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) > 0),
  created_at timestamptz not null default now()
);

create table public.shop_memberships (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  role public.shop_role not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint shop_memberships_revocation_after_creation check (revoked_at is null or revoked_at >= created_at)
);

create index shop_memberships_user_history_idx on public.shop_memberships(user_id, created_at desc);
create index shop_memberships_shop_history_idx on public.shop_memberships(shop_id, created_at desc);
create unique index shop_memberships_one_active_per_shop_user_idx
  on public.shop_memberships(shop_id, user_id) where revoked_at is null;

create function public.prevent_shop_membership_history_mutation()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if tg_op = 'DELETE' then
    raise exception 'shop membership history cannot be deleted' using errcode = '23514';
  end if;

  if old.revoked_at is null
     and new.revoked_at is not null
     and new.id = old.id
     and new.shop_id = old.shop_id
     and new.user_id = old.user_id
     and new.role = old.role
     and new.created_at = old.created_at then
    return new;
  end if;

  raise exception 'shop membership history is append-oriented; only revocation is allowed' using errcode = '23514';
end;
$function$;

create trigger shop_memberships_append_or_revoke
  before update or delete on public.shop_memberships
  for each row execute function public.prevent_shop_membership_history_mutation();

alter table public.shops enable row level security;
alter table public.shop_memberships enable row level security;

revoke all on table public.shops, public.shop_memberships from anon, authenticated;
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated, service_role;

grant usage on type public.shop_role to authenticated;
grant select on table public.shops, public.shop_memberships to authenticated;
grant all on table public.shops, public.shop_memberships to service_role;

commit;
