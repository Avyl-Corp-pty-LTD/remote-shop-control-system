begin;

-- Shop-specific, immutable policy snapshots. A policy row governs only
-- authorizations created after effective_at; existing authorizations retain
-- their stored policy_version.
create table private.shop_refund_policies (
  shop_id uuid not null references public.shops(id) on delete restrict,
  version_number integer not null check(version_number > 0),
  effective_at timestamptz not null,
  return_window_days integer not null check(return_window_days between 0 and 3650),
  worker_per_refund_cents bigint not null check(worker_per_refund_cents >= 0),
  worker_daily_cents bigint not null check(worker_daily_cents >= 0),
  shop_daily_cents bigint not null check(shop_daily_cents >= 0),
  allowed_reasons text[] not null check(cardinality(allowed_reasons) between 1 and 32),
  allowed_conditions text[] not null check(cardinality(allowed_conditions) between 1 and 8),
  require_return boolean not null,
  allow_card_funded_cash boolean not null default false,
  owner_approval_reasons text[] not null default '{}',
  blocked_reasons text[] not null default '{}',
  repeat_refund_threshold integer not null check(repeat_refund_threshold between 1 and 20),
  created_by uuid not null references auth.users(id) on delete restrict,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,version_number),
  unique(shop_id,effective_at)
);

create table private.shop_refund_worker_authority (
  shop_id uuid not null,
  worker_user_id uuid not null references auth.users(id) on delete restrict,
  per_refund_cents bigint not null check(per_refund_cents >= 0),
  daily_cents bigint not null check(daily_cents >= 0),
  enabled boolean not null,
  changed_by uuid not null references auth.users(id) on delete restrict,
  changed_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,worker_user_id)
);

create table private.shop_refund_policy_audit (
  shop_id uuid not null,
  version_number integer not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  change_kind text not null check(change_kind in ('policy_created','policy_updated','worker_authority_set')),
  subject_user_id uuid,
  effective_at timestamptz not null,
  policy_snapshot jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,version_number,actor_user_id,change_kind,recorded_at),
  foreign key(shop_id,version_number) references private.shop_refund_policies(shop_id,version_number) on delete restrict
);

create table private.sale_refund_approval_requests (
  shop_id uuid not null references public.shops(id) on delete restrict,
  id uuid not null,
  sale_id uuid not null,
  worker_user_id uuid not null references auth.users(id) on delete restrict,
  policy_version integer not null,
  business_date date not null,
  request_payload jsonb not null,
  payload_fingerprint text not null check(payload_fingerprint ~ '^[0-9a-f]{64}$'),
  requested_cash_cents bigint not null check(requested_cash_cents > 0),
  escalation_code text not null,
  state text not null check(state in ('pending','approved','declined','used','expired')),
  created_at timestamptz not null default clock_timestamp(),
  decided_by uuid references auth.users(id) on delete restrict,
  decided_at timestamptz,
  decision_note text,
  primary key(shop_id,id),
  foreign key(shop_id,sale_id) references public.sales(shop_id,id) on delete restrict,
  foreign key(shop_id,policy_version) references private.shop_refund_policies(shop_id,version_number) on delete restrict,
  check((state in ('approved','declined','used','expired'))=(decided_at is not null)),
  check((decided_by is null)=(decided_at is null))
);
create table private.sale_refund_approval_decisions (
  shop_id uuid not null,
  request_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  decision text not null check(decision in ('approved','declined')),
  note text,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,request_id),
  foreign key(shop_id,request_id) references private.sale_refund_approval_requests(shop_id,id) on delete restrict
);
create unique index sale_refund_one_pending_payload_uidx
  on private.sale_refund_approval_requests(shop_id,worker_user_id,payload_fingerprint)
  where state in ('pending','approved');
create index sale_refund_approval_queue_idx
  on private.sale_refund_approval_requests(shop_id,state,created_at desc);

alter table private.sale_refund_authorizations drop constraint sale_refund_authorizations_authorized_role_check;
alter table private.sale_refund_authorizations add constraint sale_refund_authorizations_authorized_role_check
  check(authorized_role in ('owner','worker'));
alter table private.sale_refund_authorizations add column policy_version integer;
alter table private.sale_refund_authorizations add column policy_business_date date;
alter table private.sale_refund_authorizations add column policy_cash_amount_cents bigint
  check(policy_cash_amount_cents is null or policy_cash_amount_cents >= 0);
alter table private.sale_refund_authorizations add constraint sale_refund_policy_snapshot_fk
  foreign key(shop_id,policy_version) references private.shop_refund_policies(shop_id,version_number) on delete restrict;
alter table private.sale_refund_authorizations add constraint sale_refund_policy_snapshot_shape
  check((policy_version is null and policy_business_date is null and policy_cash_amount_cents is null)
     or (policy_version is not null and policy_business_date is not null and policy_cash_amount_cents is not null));

create function public.owner_set_refund_policy_v1(
  p_shop_id uuid,p_return_window_days integer,p_worker_per_refund_cents text,
  p_worker_daily_cents text,p_shop_daily_cents text,p_allowed_reasons text[],
  p_allowed_conditions text[],p_require_return boolean,p_allow_card_funded_cash boolean,
  p_owner_approval_reasons text[],p_blocked_reasons text[],p_repeat_refund_threshold integer
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); membership uuid; per_refund bigint; worker_day bigint; shop_day bigint;
  next_version integer; effective timestamptz:=clock_timestamp(); policy private.shop_refund_policies;
begin
  if actor is null or p_shop_id is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  select m.id into membership from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor
    and m.role='owner' and m.revoked_at is null;
  if membership is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  if p_return_window_days not between 0 and 3650 or p_repeat_refund_threshold not between 1 and 20
    or p_require_return is null or p_allow_card_funded_cash is null
    or coalesce(cardinality(p_allowed_reasons),0) not between 1 and 32
    or coalesce(cardinality(p_allowed_conditions),0) not between 1 and 8
    or cardinality(coalesce(p_owner_approval_reasons,'{}'))>32
    or cardinality(coalesce(p_blocked_reasons,'{}'))>32
    or exists(select 1 from unnest(coalesce(p_allowed_reasons,'{}')) r where r !~ '^[a-z][a-z0-9_]{0,63}$')
    or exists(select 1 from unnest(coalesce(p_allowed_conditions,'{}')) r where r !~ '^[a-z][a-z0-9_]{0,63}$')
    or exists(select 1 from unnest(coalesce(p_owner_approval_reasons,'{}')) r where r !~ '^[a-z][a-z0-9_]{0,63}$')
    or exists(select 1 from unnest(coalesce(p_blocked_reasons,'{}')) r where r !~ '^[a-z][a-z0-9_]{0,63}$') then
    return jsonb_build_object('ok',false,'code','invalid_policy');
  end if;
  begin
    per_refund:=private.parse_credit_cents(p_worker_per_refund_cents);
    worker_day:=private.parse_credit_cents(p_worker_daily_cents);
    shop_day:=private.parse_credit_cents(p_shop_daily_cents);
  exception when others then return jsonb_build_object('ok',false,'code','invalid_policy_amount'); end;
  if per_refund<0 or worker_day<per_refund or shop_day<worker_day then
    return jsonb_build_object('ok',false,'code','invalid_policy_limits');
  end if;
  perform 1 from public.shops s where s.id=p_shop_id for update;
  select coalesce(max(x.version_number),0)+1 into next_version from private.shop_refund_policies x where x.shop_id=p_shop_id;
  insert into private.shop_refund_policies(shop_id,version_number,effective_at,return_window_days,
    worker_per_refund_cents,worker_daily_cents,shop_daily_cents,allowed_reasons,allowed_conditions,
    require_return,allow_card_funded_cash,owner_approval_reasons,blocked_reasons,repeat_refund_threshold,created_by)
  values(p_shop_id,next_version,effective,p_return_window_days,per_refund,worker_day,shop_day,
    p_allowed_reasons,p_allowed_conditions,p_require_return,p_allow_card_funded_cash,
    coalesce(p_owner_approval_reasons,'{}'),coalesce(p_blocked_reasons,'{}'),p_repeat_refund_threshold,actor)
  returning * into policy;
  insert into private.shop_refund_policy_audit(shop_id,version_number,actor_user_id,change_kind,effective_at,policy_snapshot)
  values(p_shop_id,next_version,actor,case when next_version=1 then 'policy_created' else 'policy_updated' end,
    effective,to_jsonb(policy));
  return jsonb_build_object('ok',true,'code','refund_policy_saved','version',next_version,'effectiveAt',effective);
end
$function$;

create function public.owner_set_refund_worker_authority_v1(
  p_shop_id uuid,p_worker_user_id uuid,p_per_refund_cents text,p_daily_cents text,p_enabled boolean
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); per_refund bigint; daily bigint; current_policy private.shop_refund_policies;
begin
  if actor is null or p_shop_id is null or p_worker_user_id is null or p_enabled is null then
    return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  perform private.require_owner_dashboard(p_shop_id);
  if not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=p_worker_user_id
      and m.role='worker' and m.revoked_at is null) then return jsonb_build_object('ok',false,'code','worker_unavailable'); end if;
  begin per_refund:=private.parse_credit_cents(p_per_refund_cents); daily:=private.parse_credit_cents(p_daily_cents);
  exception when others then return jsonb_build_object('ok',false,'code','invalid_authority_amount'); end;
  if per_refund<0 or daily<per_refund then return jsonb_build_object('ok',false,'code','invalid_authority_limits'); end if;
  select * into current_policy from private.shop_refund_policies p where p.shop_id=p_shop_id order by p.version_number desc limit 1;
  if current_policy.shop_id is null then return jsonb_build_object('ok',false,'code','refund_policy_not_configured'); end if;
  perform 1 from public.shops s where s.id=p_shop_id for update;
  insert into private.shop_refund_worker_authority(shop_id,worker_user_id,per_refund_cents,daily_cents,enabled,changed_by)
  values(p_shop_id,p_worker_user_id,per_refund,daily,p_enabled,actor)
  on conflict(shop_id,worker_user_id) do update set per_refund_cents=excluded.per_refund_cents,
    daily_cents=excluded.daily_cents,enabled=excluded.enabled,changed_by=excluded.changed_by,changed_at=clock_timestamp();
  insert into private.shop_refund_policy_audit(shop_id,version_number,actor_user_id,change_kind,subject_user_id,effective_at,policy_snapshot)
  values(p_shop_id,current_policy.version_number,actor,'worker_authority_set',p_worker_user_id,clock_timestamp(),
    jsonb_build_object('perRefundCents',per_refund::text,'dailyCents',daily::text,'enabled',p_enabled));
  return jsonb_build_object('ok',true,'code','worker_refund_authority_saved');
end
$function$;

create function public.owner_refund_policy_v1(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); policy private.shop_refund_policies;
begin
  perform private.require_owner_dashboard(p_shop_id);
  select * into policy from private.shop_refund_policies p where p.shop_id=p_shop_id order by p.version_number desc limit 1;
  if policy.shop_id is null then return jsonb_build_object('available',false,'code','policy_not_configured'); end if;
  return jsonb_build_object('available',true,'version',policy.version_number,'effectiveAt',policy.effective_at,
    'returnWindowDays',policy.return_window_days,'workerPerRefundCents',policy.worker_per_refund_cents::text,
    'workerDailyCents',policy.worker_daily_cents::text,'shopDailyCents',policy.shop_daily_cents::text,
    'allowedReasons',policy.allowed_reasons,'allowedConditions',policy.allowed_conditions,'requireReturn',policy.require_return,
    'allowCardFundedCash',policy.allow_card_funded_cash,'ownerApprovalReasons',policy.owner_approval_reasons,
    'blockedReasons',policy.blocked_reasons,'repeatRefundThreshold',policy.repeat_refund_threshold,
    'workers',(select coalesce(jsonb_agg(jsonb_build_object('workerUserId',a.worker_user_id,'perRefundCents',a.per_refund_cents::text,
       'dailyCents',a.daily_cents::text,'enabled',a.enabled) order by a.worker_user_id),'[]'::jsonb)
       from private.shop_refund_worker_authority a where a.shop_id=p_shop_id),
    'history',(select coalesce(jsonb_agg(jsonb_build_object('version',h.version_number,'kind',h.change_kind,
       'actorUserId',h.actor_user_id,'subjectUserId',h.subject_user_id,'recordedAt',h.recorded_at,
       'snapshot',h.policy_snapshot) order by h.recorded_at desc),'[]'::jsonb)
       from private.shop_refund_policy_audit h where h.shop_id=p_shop_id));
end
$function$;

create function public.worker_refund_policy_v1(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare actor uuid:=private.require_stock_reader(p_shop_id); policy private.shop_refund_policies; authority private.shop_refund_worker_authority;
begin
  if not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='worker' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode='42501'; end if;
  select * into policy from private.shop_refund_policies p where p.shop_id=p_shop_id order by p.version_number desc limit 1;
  select * into authority from private.shop_refund_worker_authority a where a.shop_id=p_shop_id and a.worker_user_id=actor;
  if policy.shop_id is null then return jsonb_build_object('available',false,'code','policy_not_configured'); end if;
  return jsonb_build_object('available',true,'version',policy.version_number,'effectiveAt',policy.effective_at,
    'returnWindowDays',policy.return_window_days,'perRefundCents',least(policy.worker_per_refund_cents,coalesce(authority.per_refund_cents,0))::text,
    'dailyCents',least(policy.worker_daily_cents,coalesce(authority.daily_cents,0))::text,
    'delegated',coalesce(authority.enabled,false),'allowedReasons',policy.allowed_reasons,
    'allowedConditions',policy.allowed_conditions,'requireReturn',policy.require_return,
    'allowCardFundedCash',policy.allow_card_funded_cash,'ownerApprovalReasons',policy.owner_approval_reasons,
    'blockedReasons',policy.blocked_reasons,'repeatRefundThreshold',policy.repeat_refund_threshold);
end
$function$;

create function public.owner_decide_refund_approval_v1(p_shop_id uuid,p_request_id uuid,p_decision text,p_note text default null)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); request private.sale_refund_approval_requests;
begin
  perform private.require_owner_dashboard(p_shop_id);
  if p_request_id is null or p_decision not in ('approved','declined') or length(coalesce(p_note,''))>500 then
    return jsonb_build_object('ok',false,'code','invalid_decision'); end if;
  perform 1 from public.shops s where s.id=p_shop_id for update;
  select * into request from private.sale_refund_approval_requests r where r.shop_id=p_shop_id and r.id=p_request_id for update;
  if request.id is null then return jsonb_build_object('ok',false,'code','request_not_found'); end if;
  if request.state<>'pending' then return jsonb_build_object('ok',false,'code','request_already_resolved'); end if;
  update private.sale_refund_approval_requests set state=p_decision,decided_by=actor,decided_at=clock_timestamp(),decision_note=nullif(btrim(p_note),'')
    where shop_id=p_shop_id and id=p_request_id;
  insert into private.sale_refund_approval_decisions(shop_id,request_id,actor_user_id,decision,note)
    values(p_shop_id,p_request_id,actor,p_decision,nullif(btrim(p_note),''));
  return jsonb_build_object('ok',true,'code',case when p_decision='approved' then 'refund_approval_granted' else 'refund_approval_declined' end);
end
$function$;

create function public.owner_refund_approval_queue_v1(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
begin
  perform private.require_owner_dashboard(p_shop_id);
  return coalesce((select jsonb_agg(jsonb_build_object('requestId',r.id,'saleId',r.sale_id,
    'workerUserId',r.worker_user_id,'policyVersion',r.policy_version,'businessDate',r.business_date,
    'payload',r.request_payload,'cashAmountCents',r.requested_cash_cents::text,
    'escalationCode',r.escalation_code,'createdAt',r.created_at,'state',r.state,
    'decidedAt',r.decided_at,'decisionNote',r.decision_note) order by r.created_at)
    from private.sale_refund_approval_requests r where r.shop_id=p_shop_id and r.state in ('pending','approved')),'[]'::jsonb);
end
$function$;

revoke all on function public.owner_set_refund_policy_v1(uuid,integer,text,text,text,text[],text[],boolean,boolean,text[],text[],integer) from public,anon,service_role;
grant execute on function public.owner_set_refund_policy_v1(uuid,integer,text,text,text,text[],text[],boolean,boolean,text[],text[],integer) to authenticated;
revoke all on function public.owner_set_refund_worker_authority_v1(uuid,uuid,text,text,boolean) from public,anon,service_role;
grant execute on function public.owner_set_refund_worker_authority_v1(uuid,uuid,text,text,boolean) to authenticated;
revoke all on function public.owner_refund_policy_v1(uuid) from public,anon,service_role;
grant execute on function public.owner_refund_policy_v1(uuid) to authenticated;
revoke all on function public.worker_refund_policy_v1(uuid) from public,anon,service_role;
grant execute on function public.worker_refund_policy_v1(uuid) to authenticated;
revoke all on function public.owner_decide_refund_approval_v1(uuid,uuid,text,text) from public,anon,service_role;
grant execute on function public.owner_decide_refund_approval_v1(uuid,uuid,text,text) to authenticated;
revoke all on function public.owner_refund_approval_queue_v1(uuid) from public,anon,service_role;
grant execute on function public.owner_refund_approval_queue_v1(uuid) to authenticated;

do $rls$
declare relation_name text;
begin
  foreach relation_name in array array['shop_refund_policies','shop_refund_worker_authority','shop_refund_policy_audit','sale_refund_approval_requests','sale_refund_approval_decisions'] loop
    execute format('alter table private.%I enable row level security',relation_name);
    execute format('alter table private.%I force row level security',relation_name);
    execute format('revoke all on private.%I from public,anon,authenticated,service_role',relation_name);
  end loop;
end
$rls$;

commit;
