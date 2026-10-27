begin;

-- An explicit credit decision overrides (but does not rewrite) the legacy
-- shop-default behavior. Customers that predate this table keep their current
-- effective limit until an Owner records an explicit decision.
create table private.customer_credit_access_decisions (
  shop_id uuid not null,
  customer_id uuid not null,
  version_no integer not null check (version_no > 0),
  request_id uuid not null,
  credit_enabled boolean not null,
  limit_cents bigint,
  recorded_by uuid not null,
  recorded_membership_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (shop_id, customer_id, version_no),
  unique (shop_id, request_id),
  foreign key (shop_id, customer_id) references public.customers(shop_id, id) on delete restrict,
  foreign key (recorded_membership_id, shop_id, recorded_by)
    references public.shop_memberships(id, shop_id, user_id) on delete restrict,
  check ((credit_enabled and limit_cents is not null and limit_cents >= 0)
      or (not credit_enabled and limit_cents is null))
);

create function private.guard_customer_credit_access_decision()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare expected_version integer;
begin
  if tg_op='INSERT' then
    if current_setting('avyl.customer_credit_access_write',true)
        is distinct from new.shop_id::text||':'||new.customer_id::text||':'||new.request_id::text then
      raise exception 'customer credit access decision requires a trusted command' using errcode='42501';
    end if;
    select coalesce(max(d.version_no),0)+1 into expected_version
      from private.customer_credit_access_decisions d
      where d.shop_id=new.shop_id and d.customer_id=new.customer_id;
    if new.version_no<>expected_version then
      raise exception 'customer credit access decision version conflict' using errcode='23514';
    end if;
    return new;
  end if;
  raise exception 'customer credit access decisions are append only' using errcode='42501';
end
$function$;
create trigger customer_credit_access_decision_append_only
  before insert or update or delete on private.customer_credit_access_decisions
  for each row execute function private.guard_customer_credit_access_decision();

create function private.reject_customer_credit_access_truncate()
returns trigger language plpgsql set search_path=''
as $function$
begin
  raise exception 'customer credit access decisions are append only' using errcode='0A000';
end
$function$;
create trigger customer_credit_access_decision_no_truncate
  before truncate on private.customer_credit_access_decisions
  for each statement execute function private.reject_customer_credit_access_truncate();
alter table private.customer_credit_access_decisions enable row level security;
alter table private.customer_credit_access_decisions force row level security;

create function private.seed_customer_credit_access_denied()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare membership_id uuid; request uuid:=gen_random_uuid();
begin
  if current_setting('avyl.customer_registration_credit_guard',true)
      is distinct from new.shop_id::text||':'||new.id::text then return new; end if;
  select m.id into membership_id from public.shop_memberships m
    where m.shop_id=new.shop_id and m.user_id=new.created_by and m.role='owner' and m.revoked_at is null
    order by m.created_at,m.id limit 1;
  if membership_id is null then raise exception 'owner registration required' using errcode='42501'; end if;
  perform set_config('avyl.customer_credit_access_write',new.shop_id::text||':'||new.id::text||':'||request::text,true);
  insert into private.customer_credit_access_decisions
    (shop_id,customer_id,version_no,request_id,credit_enabled,limit_cents,recorded_by,recorded_membership_id)
  values(new.shop_id,new.id,1,request,false,null,new.created_by,membership_id);
  perform set_config('avyl.customer_credit_access_write','untrusted',true);
  return new;
end
$function$;
create trigger seed_new_customer_credit_denied
  after insert on public.customers for each row execute function private.seed_customer_credit_access_denied();

create or replace function private.effective_credit_limit(target_shop uuid,target_customer uuid)
returns bigint language sql stable security definer set search_path=''
as $function$
  select case when decision.customer_id is not null then
      case when decision.credit_enabled then decision.limit_cents else null end
    else coalesce(
      (select l.limit_cents from public.customer_credit_limits l where l.shop_id=target_shop and l.customer_id=target_customer order by l.version_no desc limit 1),
      (select p.default_limit_cents from public.credit_policies p where p.shop_id=target_shop order by p.version_no desc limit 1)
    ) end
  from (select target_customer customer_id) requested
  left join lateral (
    select d.customer_id,d.credit_enabled,d.limit_cents
    from private.customer_credit_access_decisions d
    where d.shop_id=target_shop and d.customer_id=target_customer
    order by d.version_no desc limit 1
  ) decision on true
$function$;

create function public.owner_register_customer(
  p_shop_id uuid,p_customer_id uuid,p_name text,p_surname text,p_phone text,
  p_id_number text,p_identity_inspected boolean
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare result jsonb;
begin
  if auth.uid() is null or not exists (
    select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=auth.uid()
      and m.role='owner' and m.revoked_at is null
  ) then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  result:=public.register_customer(p_shop_id,p_customer_id,p_name,p_surname,p_phone,p_id_number,p_identity_inspected);
  return result;
end
$function$;

-- Retain the canonical RPC contract for existing Owner clients and tests, but
-- enforce Owner authority inside it so a Worker cannot register by bypassing
-- the new UI wrapper.
create or replace function public.register_customer(
  p_shop_id uuid,p_customer_id uuid,p_name text,p_surname text,p_phone text,
  p_id_number text,p_identity_inspected boolean
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); actor_role public.shop_role; norm_id text; phone text; blind bytea;
  owner_id uuid; profile public.customer_profile_versions; ident private.customer_identity_versions;
begin
  if actor is null or p_shop_id is null or p_customer_id is null then
    return jsonb_build_object('ok',false,'code','not_authorized');
  end if;
  select m.role into actor_role from public.shop_memberships m where m.shop_id=p_shop_id
    and m.user_id=actor and m.revoked_at is null for share;
  if actor_role is distinct from 'owner' then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  if p_identity_inspected is distinct from true then return jsonb_build_object('ok',false,'code','invalid_identity'); end if;
  norm_id:=private.normalize_sa_id(p_id_number); phone:=private.normalize_phone(p_phone);
  if norm_id is null then return jsonb_build_object('ok',false,'code','invalid_identity'); end if;
  if phone is null or nullif(btrim(p_name),'') is null or nullif(btrim(p_surname),'') is null
      or length(btrim(p_name))>100 or length(btrim(p_surname))>100 then
    return jsonb_build_object('ok',false,'code','invalid_customer_profile');
  end if;
  blind:=private.identity_blind(p_shop_id,norm_id,1::smallint);
  perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||p_customer_id::text,0));
  select * into profile from public.customer_profile_versions x
    where x.shop_id=p_shop_id and x.customer_id=p_customer_id order by version_no desc limit 1;
  if found then
    select * into ident from private.customer_identity_versions i
      where i.shop_id=p_shop_id and i.customer_id=p_customer_id order by version_no desc limit 1;
    if profile.name=btrim(p_name) and profile.surname=btrim(p_surname) and profile.phone_e164=phone
        and ident.blind_index=blind then
      return jsonb_build_object('ok',true,'code','registered','customerId',p_customer_id,'replayed',true);
    end if;
    return jsonb_build_object('ok',false,'code','customer_id_conflict');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||encode(blind,'hex'),1));
  select r.customer_id into owner_id from private.customer_identity_reservations r
    where r.shop_id=p_shop_id and r.blind_index=blind;
  if owner_id is not null and owner_id<>p_customer_id then
    return jsonb_build_object('ok',false,'code','customer_already_registered');
  end if;
  perform set_config('avyl.customer_registration_credit_guard',p_shop_id::text||':'||p_customer_id::text,true);
  perform set_config('avyl.customer_write','trusted:'||p_shop_id::text||':'||p_customer_id::text,true);
  insert into public.customers(shop_id,id,created_by) values(p_shop_id,p_customer_id,actor);
  insert into public.customer_profile_versions(shop_id,customer_id,version_no,name,surname,phone_e164,recorded_by)
    values(p_shop_id,p_customer_id,1,btrim(p_name),btrim(p_surname),phone,actor);
  insert into private.customer_identity_reservations(shop_id,blind_index,blind_key_version,customer_id)
    values(p_shop_id,blind,1,p_customer_id) on conflict(shop_id,blind_index) do nothing;
  if not exists(select 1 from private.customer_identity_reservations r where r.shop_id=p_shop_id
      and r.blind_index=blind and r.customer_id=p_customer_id) then
    raise exception 'customer registration invariant failed' using errcode='P0001';
  end if;
  insert into private.customer_identity_versions(shop_id,customer_id,version_no,id_ciphertext,
      encryption_key_version,blind_index,blind_key_version,verification_method,verified_by,verified_at,recorded_by)
    values(p_shop_id,p_customer_id,1,private.identity_encrypt(p_shop_id,p_customer_id,norm_id,1::smallint),
      1,blind,1,'physical_id_inspected',actor,clock_timestamp(),actor);
  perform set_config('avyl.customer_write','untrusted',true);
  perform set_config('avyl.customer_registration_credit_guard','untrusted',true);
  return jsonb_build_object('ok',true,'code','registered','customerId',p_customer_id,'replayed',false);
end
$function$;

grant execute on function public.owner_register_customer(uuid,uuid,text,text,text,text,boolean) to authenticated;

create function public.set_customer_credit_access(
  p_shop_id uuid,p_customer_id uuid,p_request_id uuid,p_credit_enabled boolean,p_limit_cents text,
  p_expected_version integer
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); membership_id uuid; amount bigint; prior private.customer_credit_access_decisions;
  current_version integer; written private.customer_credit_access_decisions;
begin
  if actor is null or p_shop_id is null or p_customer_id is null or p_request_id is null
      or p_credit_enabled is null or p_expected_version is null or p_expected_version<0 then
    return jsonb_build_object('ok',false,'code','not_authorized');
  end if;
  select m.id into membership_id from public.shop_memberships m where m.shop_id=p_shop_id
    and m.user_id=actor and m.role='owner' and m.revoked_at is null for share;
  if not found then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  if p_credit_enabled then
    begin amount:=private.parse_credit_cents(p_limit_cents);
    exception when others then return jsonb_build_object('ok',false,'code','amount_out_of_range'); end;
  elsif p_limit_cents is not null then
    return jsonb_build_object('ok',false,'code','invalid_credit_access');
  end if;
  perform private.customer_credit_lock(p_shop_id,p_customer_id);
  if not exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then
    return jsonb_build_object('ok',false,'code','customer_unavailable');
  end if;
  select * into prior from private.customer_credit_access_decisions d
    where d.shop_id=p_shop_id and d.request_id=p_request_id;
  if found then
    if prior.customer_id=p_customer_id and prior.credit_enabled=p_credit_enabled
        and prior.limit_cents is not distinct from amount then
      return jsonb_build_object('ok',true,'code','credit_access_recorded','version',prior.version_no,
        'creditEnabled',prior.credit_enabled,'limitCents',prior.limit_cents::text,'replayed',true);
    end if;
    return jsonb_build_object('ok',false,'code','credit_access_conflict');
  end if;
  select coalesce(max(d.version_no),0) into current_version from private.customer_credit_access_decisions d
    where d.shop_id=p_shop_id and d.customer_id=p_customer_id;
  if current_version<>p_expected_version then
    return jsonb_build_object('ok',false,'code','credit_access_conflict','currentVersion',current_version);
  end if;
  current_version:=current_version+1;
  perform set_config('avyl.customer_credit_access_write',p_shop_id::text||':'||p_customer_id::text||':'||p_request_id::text,true);
  insert into private.customer_credit_access_decisions
    (shop_id,customer_id,version_no,request_id,credit_enabled,limit_cents,recorded_by,recorded_membership_id)
  values(p_shop_id,p_customer_id,current_version,p_request_id,p_credit_enabled,amount,actor,membership_id)
  returning * into written;
  return jsonb_build_object('ok',true,'code','credit_access_recorded','version',written.version_no,
    'creditEnabled',written.credit_enabled,'limitCents',written.limit_cents::text,'replayed',false);
end
$function$;

-- Keep the established limit RPC usable for legacy customers that still use
-- shop defaults or customer_credit_limits. Once a customer has an explicit
-- eligibility decision, route changes through the versioned access command so
-- this older RPC cannot silently grant or overwrite access outside its audit.
create or replace function public.set_customer_credit_limit(
  p_shop_id uuid,p_customer_id uuid,p_request_id uuid,p_limit_cents text
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); actor_membership uuid; amount bigint; prior public.customer_credit_limits;
  next_version integer; written public.customer_credit_limits;
begin
  if actor is null or p_shop_id is null or p_customer_id is null or p_request_id is null then
    return jsonb_build_object('ok',false,'code','not_authorized');
  end if;
  select m.id into actor_membership from public.shop_memberships m where m.shop_id=p_shop_id
    and m.user_id=actor and m.role='owner' and m.revoked_at is null for share;
  if not found then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  begin amount:=private.parse_credit_cents(p_limit_cents);
  exception when others then return jsonb_build_object('ok',false,'code','amount_out_of_range'); end;
  perform private.customer_credit_lock(p_shop_id,p_customer_id);
  if not exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then
    return jsonb_build_object('ok',false,'code','customer_unavailable');
  end if;
  if exists(select 1 from private.customer_credit_access_decisions d
      where d.shop_id=p_shop_id and d.customer_id=p_customer_id) then
    return jsonb_build_object('ok',false,'code','credit_access_managed_by_owner_workflow');
  end if;
  select * into prior from public.customer_credit_limits l
    where l.shop_id=p_shop_id and l.customer_id=p_customer_id and l.request_id=p_request_id;
  if found then
    if prior.limit_cents=amount then return jsonb_build_object('ok',true,'code','customer_credit_limit_set',
      'version',prior.version_no,'limitCents',prior.limit_cents::text,'replayed',true); end if;
    return jsonb_build_object('ok',false,'code','customer_credit_limit_conflict');
  end if;
  select coalesce(max(l.version_no),0)+1 into next_version from public.customer_credit_limits l
    where l.shop_id=p_shop_id and l.customer_id=p_customer_id;
  perform set_config('avyl.customer_credit_limit_write',p_shop_id::text||':'||p_customer_id::text||':'||p_request_id::text,true);
  insert into public.customer_credit_limits(shop_id,customer_id,version_no,request_id,limit_cents,recorded_by,recorded_membership_id)
  values(p_shop_id,p_customer_id,next_version,p_request_id,amount,actor,actor_membership) returning * into written;
  return jsonb_build_object('ok',true,'code','customer_credit_limit_set','version',written.version_no,
    'limitCents',written.limit_cents::text,'replayed',false);
end
$function$;

create function public.owner_customer_management(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb;
begin
  if auth.uid() is null or not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id
      and m.user_id=auth.uid() and m.role='owner' and m.revoked_at is null) then
    return jsonb_build_object('ok',false,'code','not_authorized');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'customerId',x.id,'name',profile.name,'surname',profile.surname,'phone',profile.phone_e164,
    'identityVerified',identity.verified_at is not null,'registeredAt',x.created_at,
    'creditEnabled',a.credit_enabled,'legacyDefault',a.customer_id is null,
    'creditDecisionVersion',coalesce(a.version_no,0),
    'eligible',p.eligible,'eligibilityReason',p.eligibility_reason,'banActive',p.ban_active,
    'banUntilExclusive',p.ban_until_exclusive,
    'creditLimitCents',case when a.customer_id is null then p.effective_limit_cents else a.limit_cents::text end,
    'outstandingCents',p.outstanding_cents,'availableCreditCents',
      case when a.customer_id is not null and not a.credit_enabled then '0' else p.available_headroom_cents end,
    'creditHistory',coalesce(h.items,'[]'::jsonb)
  ) order by lower(profile.surname),lower(profile.name),x.id),'[]'::jsonb) into result
  from public.customers x
  join lateral (select p.name,p.surname,p.phone_e164 from public.customer_profile_versions p
    where p.shop_id=x.shop_id and p.customer_id=x.id order by p.version_no desc limit 1) profile on true
  left join lateral (select i.verified_at from private.customer_identity_versions i
    where i.shop_id=x.shop_id and i.customer_id=x.id order by i.version_no desc limit 1) identity on true
  join public.customer_credit_position_view p on p.shop_id=x.shop_id and p.customer_id=x.id
  left join lateral (select d.* from private.customer_credit_access_decisions d
    where d.shop_id=x.shop_id and d.customer_id=x.id order by d.version_no desc limit 1) a on true
  left join lateral (select jsonb_agg(jsonb_build_object('version',history.version_no,'enabled',history.credit_enabled,
      'limitCents',history.limit_cents,'recordedAt',history.recorded_at,'recordedBy',history.recorded_by)
      order by history.version_no desc,history.recorded_at desc) items
    from (
      select d.version_no,d.credit_enabled,d.limit_cents::text limit_cents,d.recorded_at,d.recorded_by
        from private.customer_credit_access_decisions d where d.shop_id=x.shop_id and d.customer_id=x.id
      union all
      select l.version_no,true,l.limit_cents::text,l.recorded_at,l.recorded_by
        from public.customer_credit_limits l where l.shop_id=x.shop_id and l.customer_id=x.id
    ) history) h on true
  where x.shop_id=p_shop_id;
  return jsonb_build_object('ok',true,'asOf',statement_timestamp(),'customers',result);
end
$function$;

create index customer_credit_access_activity_page_idx
  on private.customer_credit_access_decisions(shop_id,recorded_at desc,
    ('credit_access:'||customer_id::text||':'||lpad(version_no::text,10,'0')) desc);

-- Add the newly authoritative credit decisions to the existing canonical feed
-- without duplicating its event assembly, taxonomy, pagination or access rules.
do $owner_activity_credit_access$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef(
    'public.owner_activity_feed_v2(uuid,integer,jsonb,text,uuid,timestamp with time zone,timestamp with time zone)'::regprocedure);
  if pg_catalog.strpos(source,'''customer_credit_access_decisions''')=0 then
    anchor:=$anchor$    select r.shop_id,r.recorded_at,'resolution:'||r.id::text,'resolution','operation.resolution_recorded',$anchor$;
    replacement:=$replacement$    select d.shop_id,d.recorded_at,
      'credit_access:'||d.customer_id::text||':'||lpad(d.version_no::text,10,'0'),'customer',
      'customer.credit_limit_changed','customer_credit_access_changed',null::uuid,null::uuid,null::timestamptz,
      'owner'::text,'customer_credit_access_decisions',d.customer_id::text||':'||d.version_no::text,
      'customer',d.customer_id,'CUSTOMER_CREDIT_POLICY_RECORDED','/owner/customers'
    from private.customer_credit_access_decisions d where d.shop_id=p_shop_id
    union all
    select r.shop_id,r.recorded_at,'resolution:'||r.id::text,'resolution','operation.resolution_recorded',$replacement$;
    if pg_catalog.strpos(source,anchor)=0 then
      raise exception 'activity_credit_access_anchor_missing' using errcode='P0001';
    end if;
    source:=pg_catalog.replace(source,anchor,replacement);
  end if;
  anchor:=$actor_anchor$null::uuid,null::timestamptz,'unknown'::text,'customers',c.id::text$actor_anchor$;
  replacement:=$actor_replacement$null::uuid,null::timestamptz,
    coalesce((select m.role::text from public.shop_memberships m where m.shop_id=c.shop_id
      and m.user_id=c.created_by and m.created_at<=c.created_at order by m.created_at desc,m.id limit 1),'unknown')::text,
    'customers',c.id::text$actor_replacement$;
  if pg_catalog.strpos(source,anchor)=0 then
    raise exception 'activity_customer_actor_anchor_missing' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  execute source;
end
$owner_activity_credit_access$;

revoke all on function private.guard_customer_credit_access_decision(),private.reject_customer_credit_access_truncate(),
  private.seed_customer_credit_access_denied() from public,anon,authenticated,service_role;
revoke all on function public.owner_register_customer(uuid,uuid,text,text,text,text,boolean),
  public.set_customer_credit_access(uuid,uuid,uuid,boolean,text,integer),public.owner_customer_management(uuid)
  from public,anon,service_role;
grant execute on function public.owner_register_customer(uuid,uuid,text,text,text,text,boolean),
  public.set_customer_credit_access(uuid,uuid,uuid,boolean,text,integer),public.owner_customer_management(uuid) to authenticated;
revoke all on private.customer_credit_access_decisions from public,anon,authenticated,service_role;

commit;
