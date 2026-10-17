begin;

-- Sprint 12.0: resume is an Owner control at every shop, including legacy shops.
-- Preserve the existing lifecycle and lock ordering. Sprint 12 moves the
-- resume Owner authorization ahead of state validation and removes only the
-- legacy/regime exception from that authority rule.
create or replace function private.transition_shop_session(
  target_session_id uuid,target_shop_id uuid,expected_from public.shop_session_state,
  target_state public.shop_session_state,actor_id uuid,actor_membership_role public.shop_role
)
returns public.shop_sessions language plpgsql security definer set search_path = '' as $function$
declare session_row public.shop_sessions; next_seq integer; transition_time timestamptz;
begin
  perform set_config('avyl.session_lifecycle','trusted',true);
  perform 1 from public.shops s where s.id=target_shop_id for no key update;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select s.* into session_row from public.shop_sessions s where s.id=target_session_id and s.shop_id=target_shop_id for update;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  perform 1 from public.shop_memberships m where m.shop_id=target_shop_id and m.user_id=actor_id and m.role=actor_membership_role and m.revoked_at is null for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  if expected_from='closing' and target_state='active' and actor_membership_role<>'owner' then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  if session_row.state<>expected_from then raise exception 'illegal_transition' using errcode='P0001'; end if;
  if target_state='closing'
    and (exists(select 1 from public.closing_regime_activations a where a.shop_id=target_shop_id)
      or exists(select 1 from public.stock_count_regime_activations a where a.shop_id=target_shop_id))
    and current_setting('avyl.blind_contract',true) is distinct from '3' then
    raise exception 'stock_count_client_required' using errcode='P0001';
  end if;
  transition_time:=clock_timestamp();
  if target_state='closed' then
    if exists(select 1 from private.shop_session_close_blockers(target_session_id)) then raise exception 'close_blocked' using errcode='P0001'; end if;
    update public.shop_sessions set state='closed',closed_at=transition_time,closed_by=actor_id where id=target_session_id returning * into session_row;
  else
    update public.shop_sessions set state=target_state,closed_at=null,closed_by=null where id=target_session_id returning * into session_row;
  end if;
  select coalesce(max(h.seq),0)+1 into next_seq from public.shop_session_state_history h where h.session_id=target_session_id and h.shop_id=target_shop_id;
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
    values(target_session_id,target_shop_id,next_seq,expected_from,target_state,actor_id,actor_membership_role,transition_time);
  perform set_config('avyl.session_lifecycle','untrusted',true);
  return session_row;
end;
$function$;

create table public.owner_cash_variance_reviews (
  shop_id uuid not null,
  cash_count_id uuid not null,
  shop_session_id uuid not null,
  closing_attempt_seq integer not null,
  revision integer not null check (revision > 0),
  disposition text not null check (disposition in ('REVIEWED','REOPENED')),
  note text check (note is null or (char_length(note) <= 200 and note = btrim(note)
    and not private.contains_control_or_format(note))),
  supersedes_revision integer,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  actor_membership_id uuid not null,
  actor_role public.shop_role not null default 'owner' check (actor_role='owner'),
  recorded_at timestamptz not null default clock_timestamp(),
  review_command_id uuid not null,
  request_hash bytea not null check (octet_length(request_hash)=32),
  primary key (shop_id,cash_count_id,revision),
  unique (shop_id,review_command_id),
  foreign key (shop_id,cash_count_id,shop_session_id,closing_attempt_seq)
    references public.cash_counts(shop_id,id,shop_session_id,closing_attempt_seq) on delete restrict,
  foreign key (actor_membership_id,shop_id,actor_user_id)
    references public.shop_memberships(id,shop_id,user_id) on delete restrict,
  check ((revision=1 and supersedes_revision is null) or (revision>1 and supersedes_revision=revision-1))
);
create index owner_cash_variance_reviews_latest_idx
  on public.owner_cash_variance_reviews(shop_id,cash_count_id,revision desc);

create table public.owner_cash_variance_review_commands (
  shop_id uuid not null references public.shops(id) on delete restrict,
  review_command_id uuid not null,
  request_hash bytea not null check (octet_length(request_hash)=32),
  outcome text not null check (outcome in ('ACCEPTED','REJECTED')),
  code text not null check (code ~ '^[a-z][a-z0-9_]{0,63}$'),
  resulting_revision integer,
  current_state jsonb not null check (jsonb_typeof(current_state)='object' and octet_length(current_state::text)<=2048),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (shop_id,review_command_id),
  check ((outcome='ACCEPTED' and resulting_revision is not null and code='accepted') or
         (outcome='REJECTED' and resulting_revision is null and code<>'accepted'))
);

create function private.reject_owner_review_mutation()
returns trigger language plpgsql set search_path = '' as $function$
begin raise exception 'owner review history is immutable' using errcode='23514'; end;
$function$;
create trigger owner_cash_variance_reviews_immutable before update or delete on public.owner_cash_variance_reviews
  for each row execute function private.reject_owner_review_mutation();
create trigger owner_cash_variance_reviews_no_truncate before truncate on public.owner_cash_variance_reviews
  for each statement execute function private.reject_owner_review_mutation();
create trigger owner_cash_variance_review_commands_immutable before update or delete on public.owner_cash_variance_review_commands
  for each row execute function private.reject_owner_review_mutation();
create trigger owner_cash_variance_review_commands_no_truncate before truncate on public.owner_cash_variance_review_commands
  for each statement execute function private.reject_owner_review_mutation();

alter table public.owner_cash_variance_reviews enable row level security;
alter table public.owner_cash_variance_review_commands enable row level security;
revoke all on public.owner_cash_variance_reviews, public.owner_cash_variance_review_commands from public,anon,authenticated,service_role;

create function private.cash_variance_review_rejection(p_variance bigint)
returns text language sql immutable set search_path = '' as $function$
  select case when p_variance is null then 'no_expected_basis'
    when p_variance=0 then 'not_a_discrepancy' end
$function$;
revoke all on function private.cash_variance_review_rejection(bigint) from public,anon,authenticated,service_role;

create function public.review_cash_variance(
  p_shop_id uuid, p_session_id uuid, p_closing_attempt_seq integer, p_cash_count_id uuid,
  p_disposition text, p_note text, p_expected_revision integer, p_review_command_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  actor uuid := (select auth.uid()); member public.shop_memberships; count_row public.cash_counts;
  current_row public.owner_cash_variance_reviews; next_revision integer; normalized_note text;
  request_hash bytea; prior_command public.owner_cash_variance_review_commands;
  outcome_code text; result jsonb; subject_key text;
  state_result jsonb; session_matches boolean;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.* into member from public.shop_memberships m
    where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  if not found or member.role<>'owner' then raise exception 'not_authorized' using errcode='42501'; end if;
  if p_review_command_id is null or p_session_id is null or p_cash_count_id is null or
     p_closing_attempt_seq is null or p_expected_revision is null or p_expected_revision<0 or
     p_disposition is null or p_disposition not in ('REVIEWED','REOPENED') then
    raise exception 'invalid_review_command' using errcode='22023';
  end if;
  normalized_note := nullif(btrim(p_note),'');
  if normalized_note is not null and (char_length(normalized_note)>200 or private.contains_control_or_format(normalized_note)
      or private.contains_id_like_digits(normalized_note)) then
    raise exception 'invalid_review_note' using errcode='22023';
  end if;
  request_hash := extensions.digest(convert_to(jsonb_build_object(
    'shop_id',p_shop_id,'cash_count_id',p_cash_count_id,'session_id',p_session_id,
    'closing_attempt_seq',p_closing_attempt_seq,'disposition',p_disposition,
    'expected_revision',p_expected_revision,'note',normalized_note)::text,'UTF8'),'sha256');
  perform 1 from public.shops s where s.id=p_shop_id for key share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.* into member from public.shop_memberships m
    where m.shop_id=p_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('owner-cash-review-command:'||p_shop_id::text||':'||p_review_command_id::text,0));
  select c.* into prior_command from public.owner_cash_variance_review_commands c
    where c.shop_id=p_shop_id and c.review_command_id=p_review_command_id;
  if found then
    if prior_command.request_hash<>request_hash then
      return jsonb_build_object('outcome','CONFLICT','code','review_command_conflict');
    end if;
    return jsonb_build_object('outcome',prior_command.outcome,'code',prior_command.code,'revision',prior_command.resulting_revision,
      'current',prior_command.current_state);
  end if;
  subject_key := 'owner-cash-review-subject:'||p_shop_id::text||':'||p_cash_count_id::text;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(subject_key,0));
  select exists(select 1 from public.shop_sessions s
    where s.id=p_session_id and s.shop_id=p_shop_id) into session_matches;
  if not session_matches then
    outcome_code:='subject_not_found';
  else
    select c.* into count_row from public.cash_counts c
      where c.shop_id=p_shop_id and c.id=p_cash_count_id and c.shop_session_id=p_session_id
        and c.closing_attempt_seq=p_closing_attempt_seq;
  end if;
  -- Eligibility is the effective canonical count, whatever state its attempt is in
  -- (current, aborted or closed). A discrepancy from an aborted attempt must stay
  -- reviewable, or its attention could never close (design §12.1).
  if outcome_code='subject_not_found' then null;
  elsif not found then outcome_code:='subject_not_found';
  elsif exists(select 1 from public.cash_counts newer where newer.shop_id=count_row.shop_id
      and newer.shop_session_id=count_row.shop_session_id and newer.closing_attempt_seq=count_row.closing_attempt_seq
      and newer.supersedes_count_id=count_row.id) then outcome_code:='subject_not_found';
  elsif count_row.expected_cents is null or
      private.cash_variance_review_rejection(count_row.variance_cents) is not null then
    outcome_code:=case when count_row.expected_cents is null then 'no_expected_basis'
      else private.cash_variance_review_rejection(count_row.variance_cents) end;
  else
    select r.* into current_row from public.owner_cash_variance_reviews r
      where r.shop_id=p_shop_id and r.cash_count_id=p_cash_count_id order by r.revision desc limit 1;
    next_revision:=coalesce(current_row.revision,0)+1;
    if p_expected_revision<>coalesce(current_row.revision,0) then outcome_code:='disposition_stale';
    elsif p_disposition='REVIEWED' and current_row.disposition='REVIEWED' then outcome_code:='already_reviewed';
    elsif p_disposition='REOPENED' and current_row.disposition is distinct from 'REVIEWED' then outcome_code:='not_reviewed';
    else
      insert into public.owner_cash_variance_reviews(shop_id,cash_count_id,shop_session_id,closing_attempt_seq,
        revision,disposition,note,supersedes_revision,actor_user_id,actor_membership_id,actor_role,review_command_id,request_hash)
      values(p_shop_id,p_cash_count_id,p_session_id,p_closing_attempt_seq,next_revision,p_disposition,
        normalized_note,nullif(current_row.revision,0),actor,member.id,'owner',p_review_command_id,request_hash);
      state_result:=private.cash_variance_review_state(p_shop_id,p_cash_count_id);
      insert into public.owner_cash_variance_review_commands(shop_id,review_command_id,request_hash,outcome,code,resulting_revision,current_state)
      values(p_shop_id,p_review_command_id,request_hash,'ACCEPTED','accepted',next_revision,state_result);
      return jsonb_build_object('outcome','ACCEPTED','code','accepted','revision',next_revision,
        'current',state_result);
    end if;
  end if;
  state_result:=private.cash_variance_review_state(p_shop_id,p_cash_count_id);
  insert into public.owner_cash_variance_review_commands(shop_id,review_command_id,request_hash,outcome,code,current_state)
    values(p_shop_id,p_review_command_id,request_hash,'REJECTED',outcome_code,state_result);
  return jsonb_build_object('outcome','REJECTED','code',outcome_code,'revision',null,
    'current',state_result);
end;
$function$;

create function private.cash_variance_review_state(p_shop_id uuid,p_cash_count_id uuid)
returns jsonb language sql stable set search_path = '' as $function$
  select coalesce((select jsonb_build_object('revision',r.revision,'disposition',r.disposition,
    'status',case r.disposition when 'REVIEWED' then 'CLOSED' when 'REOPENED' then 'OPEN' end,
    'actor_user_id',r.actor_user_id,'recorded_at',r.recorded_at,'supersedes_revision',r.supersedes_revision)
    from public.owner_cash_variance_reviews r where r.shop_id=p_shop_id and r.cash_count_id=p_cash_count_id
    order by r.revision desc limit 1),jsonb_build_object('revision',0,'disposition',null,'status','OPEN'))
$function$;
revoke all on function private.cash_variance_review_state(uuid,uuid) from public,anon,authenticated;
create function public.get_cash_variance_review_state(p_shop_id uuid,p_cash_count_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
begin
  if (select auth.uid()) is null or not private.is_active_shop_owner(p_shop_id) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  if not exists(select 1 from public.cash_counts c where c.shop_id=p_shop_id and c.id=p_cash_count_id) then
    raise exception 'subject_not_found' using errcode='P0002';
  end if;
  return private.cash_variance_review_state(p_shop_id,p_cash_count_id);
end;
$function$;
revoke all on function public.get_cash_variance_review_state(uuid,uuid) from public,anon,service_role;
grant execute on function public.get_cash_variance_review_state(uuid,uuid) to authenticated;
revoke all on function public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid) from public,anon,service_role;
grant execute on function public.review_cash_variance(uuid,uuid,integer,uuid,text,text,integer,uuid) to authenticated;

create table public.worker_sync_checkin_heads (
  shop_id uuid not null,
  device_id uuid not null,
  actor_user_id uuid not null,
  membership_id uuid not null,
  pass_seq bigint not null check (pass_seq between 1 and 9007199254740991),
  check_in_id uuid not null,
  app_version text not null check (app_version ~ '^[A-Za-z0-9._+-]{1,32}$'),
  pending_count integer not null check (pending_count between 0 and 10000),
  device_label text not null check (char_length(device_label) between 1 and 40
    and not private.contains_control_or_format(device_label)),
  observed_at timestamptz not null,
  primary key(shop_id,device_id),
  foreign key(shop_id,device_id) references public.devices(shop_id,id) on delete restrict,
  foreign key(membership_id,shop_id,actor_user_id) references public.shop_memberships(id,shop_id,user_id) on delete restrict
);
alter table public.worker_sync_checkin_heads enable row level security;
revoke all on public.worker_sync_checkin_heads from public,anon,authenticated,service_role;

create function public.worker_sync_check_in(
  p_shop_id uuid,p_device_id uuid,p_pass_seq bigint,p_check_in_id uuid,
  p_app_version text,p_pending_count integer,p_device_label text
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare actor uuid := (select auth.uid()); member public.shop_memberships; enrolled public.device_actors;
  head public.worker_sync_checkin_heads; now_at timestamptz;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.* into member from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null for share;
  if not found or member.role<>'worker' then raise exception 'not_authorized' using errcode='42501'; end if;
  select d.* into enrolled from public.device_actors d where d.shop_id=p_shop_id and d.device_id=p_device_id
    and d.actor_user_id=actor and d.membership_id=member.id;
  if not found then raise exception 'device_binding_invalid' using errcode='42501'; end if;
  if p_pass_seq is null or p_pass_seq not between 1 and 9007199254740991 or p_check_in_id is null
    or p_app_version is null or p_app_version !~ '^[A-Za-z0-9._+-]{1,32}$'
    or p_pending_count is null or p_pending_count not between 0 and 10000
    or p_device_label is null or char_length(p_device_label) not between 1 and 40
    or private.contains_control_or_format(p_device_label)
    or private.contains_id_like_digits(p_device_label) then
    raise exception 'invalid_check_in' using errcode='22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('worker-check-in:'||p_shop_id::text||':'||p_device_id::text,0));
  select h.* into head from public.worker_sync_checkin_heads h where h.shop_id=p_shop_id and h.device_id=p_device_id;
  if found and head.check_in_id=p_check_in_id then
    if head.pass_seq<>p_pass_seq or head.actor_user_id<>actor or head.membership_id<>member.id
      or head.app_version<>p_app_version or head.pending_count<>p_pending_count or head.device_label<>p_device_label then
      raise exception 'check_in_identity_conflict' using errcode='P0001';
    end if;
    return jsonb_build_object('result','replay','pass_seq',head.pass_seq,'check_in_id',head.check_in_id,'observed_at',head.observed_at);
  end if;
  if found and p_pass_seq<head.pass_seq then return jsonb_build_object('result','superseded','pass_seq',head.pass_seq); end if;
  if found and p_pass_seq=head.pass_seq then raise exception 'check_in_identity_conflict' using errcode='P0001'; end if;
  now_at:=greatest(clock_timestamp(),coalesce(head.observed_at,'-infinity'::timestamptz));
  if found and now_at<head.observed_at+interval '60 seconds' then
    return jsonb_build_object('result','rate_limited','pass_seq',head.pass_seq,'observed_at',head.observed_at);
  end if;
  insert into public.worker_sync_checkin_heads(shop_id,device_id,actor_user_id,membership_id,pass_seq,check_in_id,
    app_version,pending_count,device_label,observed_at)
  values(p_shop_id,p_device_id,actor,member.id,p_pass_seq,p_check_in_id,p_app_version,p_pending_count,p_device_label,now_at)
  on conflict(shop_id,device_id) do update set actor_user_id=excluded.actor_user_id,membership_id=excluded.membership_id,
    pass_seq=excluded.pass_seq,check_in_id=excluded.check_in_id,app_version=excluded.app_version,
    pending_count=excluded.pending_count,device_label=excluded.device_label,observed_at=excluded.observed_at;
  return jsonb_build_object('result','accepted','pass_seq',p_pass_seq,'check_in_id',p_check_in_id,'observed_at',now_at);
end;
$function$;
revoke all on function public.worker_sync_check_in(uuid,uuid,bigint,uuid,text,integer,text) from public,anon,service_role;
grant execute on function public.worker_sync_check_in(uuid,uuid,bigint,uuid,text,integer,text) to authenticated;

commit;
