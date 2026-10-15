begin;

-- STOP 1 / M-A. Serialize with the still-live 11.4b activation endpoint before
-- replacing it, then make every future activation insert pass through a choke.
lock table public.stock_count_regime_activations in share row exclusive mode;

create table public.closing_regime_activation_gate (
  id boolean primary key default true check (id),
  enabled_by uuid not null references auth.users(id) on delete restrict,
  enabled_at timestamptz not null default clock_timestamp(),
  capability_version text not null check (length(capability_version) between 1 and 64)
);

create table public.closing_regime_activations (
  shop_id uuid primary key references public.shops(id) on delete restrict,
  boundary_session_id uuid,
  boundary_closing_attempt_seq integer,
  boundary_history_seq integer,
  activated_by uuid not null references auth.users(id) on delete restrict,
  activated_at timestamptz not null default clock_timestamp(),
  capability_version text not null check (length(capability_version) between 1 and 64),
  check (boundary_closing_attempt_seq is null or boundary_session_id is not null),
  foreign key (boundary_session_id, shop_id)
    references public.shop_sessions(id, shop_id) on delete restrict,
  foreign key (boundary_session_id, shop_id, boundary_history_seq)
    references public.shop_session_state_history(session_id, shop_id, seq) on delete restrict
);

create table public.closing_regime_cutover_classification (
  shop_id uuid primary key references public.shops(id) on delete restrict,
  old_boundary_session_id uuid,
  old_boundary_attempt_seq integer,
  session_state_at_m_a public.shop_session_state,
  closing_attempt_in_progress boolean not null,
  closing_context_present boolean not null,
  session_counters_present boolean not null,
  stock_counts_count bigint not null check (stock_counts_count >= 0),
  closed_sessions_count bigint not null check (closed_sessions_count >= 0),
  classification text not null check (classification in ('idle','session_open_or_active','closing_in_progress')),
  classified_at timestamptz not null default clock_timestamp(),
  check (old_boundary_attempt_seq is null or old_boundary_session_id is not null)
);

create function private.reject_closing_regime_activation_write()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_op <> 'INSERT'
     or not exists (select 1 from public.closing_regime_activation_gate g where g.id)
     or current_setting('avyl.closing_regime_activation', true) is distinct from 'trusted' then
    raise exception 'closing_regime_activation_not_enabled' using errcode='P0001';
  end if;
  return new;
end;
$function$;

create trigger stock_activation_choke
before insert on public.stock_count_regime_activations
for each row execute function private.reject_closing_regime_activation_write();
create trigger closing_activation_choke
before insert on public.closing_regime_activations
for each row execute function private.reject_closing_regime_activation_write();

create function private.reject_closing_regime_mutation()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  raise exception 'closing regime activation history is immutable' using errcode='42501';
end;
$function$;

create trigger closing_gate_immutable
before update or delete on public.closing_regime_activation_gate
for each row execute function private.reject_closing_regime_mutation();
create trigger closing_gate_no_truncate before truncate on public.closing_regime_activation_gate
for each statement execute function private.reject_closing_regime_mutation();
create trigger closing_activation_immutable
before update or delete on public.closing_regime_activations
for each row execute function private.reject_closing_regime_mutation();
create trigger closing_activation_no_truncate before truncate on public.closing_regime_activations
for each statement execute function private.reject_closing_regime_mutation();
create trigger closing_classification_immutable
before update or delete on public.closing_regime_cutover_classification
for each row execute function private.reject_closing_regime_mutation();
create trigger closing_classification_no_truncate before truncate on public.closing_regime_cutover_classification
for each statement execute function private.reject_closing_regime_mutation();

alter table public.closing_regime_activation_gate enable row level security;
alter table public.closing_regime_activations enable row level security;
alter table public.closing_regime_cutover_classification enable row level security;
revoke all on public.closing_regime_activation_gate, public.closing_regime_activations,
  public.closing_regime_cutover_classification from public, anon, authenticated, service_role;

-- One-time, immutable classification. The stock activation table is retained
-- exactly as historical 11.4b truth; only the separate classification is new.
insert into public.closing_regime_cutover_classification(
  shop_id, old_boundary_session_id, old_boundary_attempt_seq,
  session_state_at_m_a, closing_attempt_in_progress,
  closing_context_present, session_counters_present, stock_counts_count,
  closed_sessions_count, classification
)
select a.shop_id, a.boundary_session_id,
       case when h.to_state='closing' then h.seq end,
       s.state,
       coalesce(s.state='closing', false),
       coalesce(ctx.context_id is not null, false),
       coalesce(counter.shop_id is not null, false),
       (select count(*) from public.stock_counts sc where sc.shop_id=a.shop_id),
       (select count(*) from public.shop_sessions cs where cs.shop_id=a.shop_id and cs.state='closed'),
       case when s.state='closing' then 'closing_in_progress'
            when s.state in ('open','active') then 'session_open_or_active'
            else 'idle' end
from public.stock_count_regime_activations a
left join public.shop_session_state_history h
  on h.session_id=a.boundary_session_id and h.shop_id=a.shop_id and h.seq=a.boundary_history_seq
left join public.shop_sessions s on s.id=a.boundary_session_id and s.shop_id=a.shop_id
left join public.closing_attempt_contexts ctx
  on ctx.shop_id=a.shop_id and ctx.session_id=s.id and ctx.closing_attempt_seq=h.seq
left join public.shop_session_counters counter on counter.shop_id=a.shop_id;

create view public.closing_regime_rollout_status with (security_invoker=true) as
select sh.id as shop_id,
       (old.shop_id is not null) as stock_regime_activated,
       c.classification as compatibility_classification,
       c.session_state_at_m_a as current_session_state_at_m_a,
       exists(select 1 from public.closing_regime_activation_gate g where g.id) as deployment_enabled,
       (new.shop_id is not null) as closing_regime_activated,
       case
         when not exists(select 1 from public.closing_regime_activation_gate g where g.id)
           then 'deploy_application_and_enable'
         when new.shop_id is null then 'activate_shop'
         else 'no_action'
       end as outstanding_action
from public.shops sh
left join public.stock_count_regime_activations old on old.shop_id=sh.id
left join public.closing_regime_cutover_classification c on c.shop_id=sh.id
left join public.closing_regime_activations new on new.shop_id=sh.id;
revoke all on public.closing_regime_rollout_status from public, anon, authenticated;
grant select on public.closing_regime_rollout_status to service_role;

create or replace function public.activate_stock_count_regime(p_shop_id uuid,p_activated_by uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
begin
  if coalesce((select auth.role()),'')<>'service_role' then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  raise exception 'closing_regime_activation_not_enabled' using errcode='P0001';
end;
$function$;

revoke all on function private.reject_closing_regime_activation_write(),
  private.reject_closing_regime_mutation() from public, anon, authenticated, service_role;
revoke all on function public.activate_stock_count_regime(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.activate_stock_count_regime(uuid,uuid) to service_role;

commit;
