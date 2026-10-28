begin;

create table public.digital_sale_policies (
  shop_id uuid primary key references public.shops(id) on delete restrict,
  enabled boolean not null,
  ceiling_cents bigint not null check (ceiling_cents > 0),
  version_no integer not null check (version_no > 0),
  changed_by uuid not null references auth.users(id) on delete restrict,
  changed_membership_id uuid not null references public.shop_memberships(id) on delete restrict,
  changed_at timestamptz not null default clock_timestamp(),
  foreign key (changed_membership_id, shop_id, changed_by)
    references public.shop_memberships(id, shop_id, user_id) on delete restrict
);
alter table public.digital_sale_policies enable row level security;
alter table public.digital_sale_policies force row level security;
revoke all on public.digital_sale_policies from public, anon, authenticated, service_role;

create table private.digital_sale_policy_events (
  shop_id uuid not null references public.shops(id) on delete restrict,
  version_no integer not null check (version_no > 0),
  enabled boolean not null,
  ceiling_cents bigint not null check (ceiling_cents > 0),
  recorded_by uuid not null references auth.users(id) on delete restrict,
  recorded_membership_id uuid not null references public.shop_memberships(id) on delete restrict,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (shop_id, version_no),
  foreign key (recorded_membership_id, shop_id, recorded_by)
    references public.shop_memberships(id, shop_id, user_id) on delete restrict
);
alter table private.digital_sale_policy_events enable row level security;
alter table private.digital_sale_policy_events force row level security;
revoke all on private.digital_sale_policy_events from public, anon, authenticated, service_role;

create function private.guard_digital_sale_policy_event()
returns trigger language plpgsql security definer set search_path=''
as $function$
begin
  if tg_op <> 'INSERT' or current_setting('avyl.digital_sale_policy_write',true)
      is distinct from new.shop_id::text||':'||new.version_no::text then
    raise exception 'digital sale policy history is append only' using errcode='42501';
  end if;
  return new;
end
$function$;
create trigger digital_sale_policy_events_append_only
  before insert or update or delete on private.digital_sale_policy_events
  for each row execute function private.guard_digital_sale_policy_event();
create function private.reject_digital_sale_policy_truncate()
returns trigger language plpgsql set search_path=''
as $function$
begin raise exception 'digital sale policy history is append only' using errcode='0A000'; end
$function$;
create trigger digital_sale_policy_events_no_truncate before truncate on private.digital_sale_policy_events
  for each statement execute function private.reject_digital_sale_policy_truncate();

create function public.digital_sale_policy(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); role public.shop_role; policy public.digital_sale_policies;
begin
  if actor is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  select m.role into role from public.shop_memberships m where m.shop_id=p_shop_id
    and m.user_id=actor and m.revoked_at is null order by m.created_at,m.id limit 1;
  if role is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  select p.* into policy from public.digital_sale_policies p where p.shop_id=p_shop_id;
  if not found then return jsonb_build_object('ok',true,'enabled',false,'ceilingCents',null,'version',0); end if;
  return jsonb_build_object('ok',true,'enabled',policy.enabled,'ceilingCents',policy.ceiling_cents::text,'version',policy.version_no);
end
$function$;

create function public.set_digital_sale_policy(
  p_shop_id uuid,p_enabled boolean,p_ceiling_cents text,p_expected_version integer
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); member uuid; amount bigint; prior public.digital_sale_policies; next_version integer;
begin
  if actor is null or p_shop_id is null or p_enabled is null or p_expected_version is null or p_expected_version<0 then
    return jsonb_build_object('ok',false,'code','invalid_request');
  end if;
  select m.id into member from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor
    and m.role='owner' and m.revoked_at is null order by m.created_at,m.id limit 1 for share;
  if member is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  if p_ceiling_cents is null or p_ceiling_cents !~ '^[1-9][0-9]{0,18}$' then
    return jsonb_build_object('ok',false,'code','invalid_ceiling');
  end if;
  begin amount:=p_ceiling_cents::bigint; exception when numeric_value_out_of_range then
    return jsonb_build_object('ok',false,'code','invalid_ceiling'); end;
  perform pg_advisory_xact_lock(hashtextextended('digital-sale-policy:'||p_shop_id::text,0));
  select p.* into prior from public.digital_sale_policies p where p.shop_id=p_shop_id for update;
  if found then
    if prior.version_no<>p_expected_version then return jsonb_build_object('ok',false,'code','policy_conflict'); end if;
    next_version:=prior.version_no+1;
    update public.digital_sale_policies set enabled=p_enabled,ceiling_cents=amount,version_no=next_version,
      changed_by=actor,changed_membership_id=member,changed_at=clock_timestamp() where shop_id=p_shop_id;
  else
    if p_expected_version<>0 then return jsonb_build_object('ok',false,'code','policy_conflict'); end if;
    next_version:=1;
    insert into public.digital_sale_policies(shop_id,enabled,ceiling_cents,version_no,changed_by,changed_membership_id)
      values(p_shop_id,p_enabled,amount,next_version,actor,member);
  end if;
  perform set_config('avyl.digital_sale_policy_write',p_shop_id::text||':'||next_version::text,true);
  insert into private.digital_sale_policy_events(shop_id,version_no,enabled,ceiling_cents,recorded_by,recorded_membership_id)
    values(p_shop_id,next_version,p_enabled,amount,actor,member);
  perform set_config('avyl.digital_sale_policy_write','untrusted',true);
  return jsonb_build_object('ok',true,'code','policy_recorded','enabled',p_enabled,'ceilingCents',amount::text,'version',next_version);
end
$function$;

create function private.digital_sale_rejection(target_shop uuid,target_operation uuid,target_total numeric,target_lines jsonb)
returns text language plpgsql volatile security definer set search_path=''
as $function$
declare policy public.digital_sale_policies; digital_total numeric;
begin
  if not exists(select 1 from jsonb_array_elements(target_lines) x(value) where x.value->>'product_kind'='digital_service') then
    return null;
  end if;
  if current_setting('avyl.digital_sale_submit',true) is distinct from target_shop::text||':'||target_operation::text then
    return 'digital_sale_online_only';
  end if;
  select p.* into policy from public.digital_sale_policies p where p.shop_id=target_shop for share;
  if not found or not policy.enabled then return 'digital_sale_disabled'; end if;
  select coalesce(sum((x.value->>'line_total_cents')::numeric),0) into digital_total
    from jsonb_array_elements(target_lines) x(value) where x.value->>'product_kind'='digital_service';
  if digital_total>policy.ceiling_cents::numeric or exists(
      select 1 from jsonb_array_elements(target_lines) x(value)
      where x.value->>'product_kind'='digital_service'
        and (x.value->>'line_total_cents')::numeric>policy.ceiling_cents::numeric) then
    return 'digital_sale_ceiling_exceeded';
  end if;
  return null;
end
$function$;

create function public.record_digital_sale(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare shop uuid; op_id uuid; actor uuid:=auth.uid(); member public.shop_memberships;
begin
  if actor is null or jsonb_typeof(p_envelope)<>'object' then
    return jsonb_build_object('ok',false,'code','not_authorized');
  end if;
  begin
    shop:=(p_envelope->>'shopId')::uuid;
    op_id:=(p_envelope->>'operationId')::uuid;
  exception when others then return jsonb_build_object('ok',false,'code','invalid_envelope'); end;
  select m.* into member from public.shop_memberships m where m.shop_id=shop and m.user_id=actor
    and m.revoked_at is null order by m.created_at,m.id limit 1 for share;
  if not found or member.role not in ('owner'::public.shop_role,'worker'::public.shop_role) then
    return jsonb_build_object('ok',false,'code','not_authorized');
  end if;
  if jsonb_typeof(p_envelope#>'{payload,lines}')<>'array' or jsonb_array_length(p_envelope#>'{payload,lines}')=0 then
    return jsonb_build_object('ok',false,'code','invalid_payload');
  end if;
  if not exists(
    select 1 from jsonb_array_elements(p_envelope#>'{payload,lines}') l(value)
      join public.products p on p.shop_id=shop and p.id=(l.value->>'productId')::uuid
    where p.kind='digital_service'
  ) then return jsonb_build_object('ok',false,'code','digital_product_unavailable'); end if;
  if exists(
    select 1 from jsonb_array_elements(p_envelope#>'{payload,lines}') l(value)
    left join public.products p on p.shop_id=shop and p.id=(l.value->>'productId')::uuid
    where p.id is null or not p.is_active
  ) then return jsonb_build_object('ok',false,'code','digital_product_unavailable'); end if;
  perform set_config('avyl.digital_sale_submit',shop::text||':'||op_id::text,true);
  return public.create_sale(p_envelope);
end
$function$;

-- Digital sales still flow through the canonical sale writer and its credit,
-- cash, operation and audit controls. Register the new direct consumer in the
-- existing credit capability manifest.
insert into private.credit_consumer_registry(consumer_signature,classification)
values('public.record_digital_sale(jsonb)','ledger_consumer');
do $sprint14_digital_consumer$
declare source text; anchor text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  anchor:=$anchor$        "public.owner_customer_management(uuid)":"ledger_consumer"$anchor$;
  replacement:=anchor||E',\n        "public.record_digital_sale(jsonb)":"ledger_consumer"';
  if pg_catalog.strpos(source,anchor)=0 or
      pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))
        <>pg_catalog.length(anchor) then
    raise exception 'sprint14_digital_consumer_assertion_anchor_missing' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  execute source;
end
$sprint14_digital_consumer$;

-- Preserve the canonical sale writer and add policy checks at its validated-line boundary.
do $patch$
declare source text; anchor text; replacement text;
begin
  source:=pg_get_functiondef('public.create_sale(jsonb)'::regprocedure);
  anchor:=$a$ end loop;
 for payment in select x.value from jsonb_array_elements(payload->'payments') x(value) loop $a$;
  replacement:=$r$ end loop;
 constraint_name:=private.digital_sale_rejection(shop,op_id,total_value,lines);
 if constraint_name is not null then return private.sale_result(shop,op_id,'rejected',constraint_name); end if;
 for payment in select x.value from jsonb_array_elements(payload->'payments') x(value) loop $r$;
  if position(anchor in source)=0 then raise exception 'create_sale digital policy insertion anchor changed' using errcode='P0001'; end if;
  source:=replace(source,anchor,replacement);
  execute source;
end
$patch$;

-- Keep the Sprint 13.2A executable capability assertion pinned to the reviewed
-- sale writer body after the additive policy gate is inserted.
do $sale_writer_pin$
declare source text; old_fingerprint text:='af4565ee4139a590b06ec45acef4d979864f8633f84df239bc772e47f7d7ed34';
  new_fingerprint text;
begin
  new_fingerprint:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.create_sale(jsonb)'::regprocedure),'sha256'),'hex');
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  if pg_catalog.strpos(source,old_fingerprint)=0 or
      pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_fingerprint,''))<>pg_catalog.length(old_fingerprint) then
    raise exception 'sprint14_sale_writer_pin_anchor_missing' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,old_fingerprint,new_fingerprint);
  execute source;
end
$sale_writer_pin$;

-- The public wrapper is the only path that can set the online digital-sale marker.
revoke all on function public.digital_sale_policy(uuid),public.set_digital_sale_policy(uuid,boolean,text,integer),
  public.record_digital_sale(jsonb),private.digital_sale_rejection(uuid,uuid,numeric,jsonb),
  private.guard_digital_sale_policy_event(),private.reject_digital_sale_policy_truncate()
  from public,anon,service_role;
grant execute on function public.digital_sale_policy(uuid),public.set_digital_sale_policy(uuid,boolean,text,integer),
  public.record_digital_sale(jsonb) to authenticated;

-- Worker registration is deliberately a narrow wrapper around the same identity-safe registration logic.
create or replace function public.register_customer(
  p_shop_id uuid,p_customer_id uuid,p_name text,p_surname text,p_phone text,
  p_id_number text,p_identity_inspected boolean
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); actor_role public.shop_role; worker_scope text;
begin
  if actor is null or p_shop_id is null or p_customer_id is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  select m.role into actor_role from public.shop_memberships m where m.shop_id=p_shop_id
    and m.user_id=actor and m.revoked_at is null for share;
  worker_scope:=current_setting('avyl.worker_customer_registration',true);
  if actor_role is distinct from 'owner' and
      (actor_role is distinct from 'worker' or
       worker_scope is distinct from p_shop_id::text||':'||p_customer_id::text) then
    return jsonb_build_object('ok',false,'code','not_authorized');
  end if;
  return private.register_customer_core(p_shop_id,p_customer_id,p_name,p_surname,p_phone,p_id_number,p_identity_inspected,actor);
end
$function$;

create function private.register_customer_core(
  p_shop_id uuid,p_customer_id uuid,p_name text,p_surname text,p_phone text,
  p_id_number text,p_identity_inspected boolean,p_actor uuid
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare norm_id text; phone text; blind bytea; owner_id uuid;
  profile public.customer_profile_versions; ident private.customer_identity_versions;
begin
  if p_identity_inspected is distinct from true then return jsonb_build_object('ok',false,'code','invalid_identity'); end if;
  norm_id:=private.normalize_sa_id(p_id_number); phone:=private.normalize_phone(p_phone);
  if norm_id is null then return jsonb_build_object('ok',false,'code','invalid_identity'); end if;
  if phone is null or nullif(btrim(p_name),'') is null or nullif(btrim(p_surname),'') is null
      or length(btrim(p_name))>100 or length(btrim(p_surname))>100 then
    return jsonb_build_object('ok',false,'code','invalid_customer_profile');
  end if;
  blind:=private.identity_blind(p_shop_id,norm_id,1::smallint);
  perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||p_customer_id::text,0));
  select * into profile from public.customer_profile_versions x where x.shop_id=p_shop_id and x.customer_id=p_customer_id order by version_no desc limit 1;
  if found then
    select * into ident from private.customer_identity_versions i where i.shop_id=p_shop_id and i.customer_id=p_customer_id order by version_no desc limit 1;
    if profile.name=btrim(p_name) and profile.surname=btrim(p_surname) and profile.phone_e164=phone and ident.blind_index=blind then
      return jsonb_build_object('ok',true,'code','registered','customerId',p_customer_id,'replayed',true);
    end if;
    return jsonb_build_object('ok',false,'code','customer_id_conflict');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||encode(blind,'hex'),1));
  select r.customer_id into owner_id from private.customer_identity_reservations r where r.shop_id=p_shop_id and r.blind_index=blind;
  if owner_id is not null and owner_id<>p_customer_id then return jsonb_build_object('ok',false,'code','customer_already_registered'); end if;
  perform set_config('avyl.customer_registration_credit_guard',p_shop_id::text||':'||p_customer_id::text,true);
  perform set_config('avyl.customer_write','trusted:'||p_shop_id::text||':'||p_customer_id::text,true);
  insert into public.customers(shop_id,id,created_by) values(p_shop_id,p_customer_id,p_actor);
  insert into public.customer_profile_versions(shop_id,customer_id,version_no,name,surname,phone_e164,recorded_by)
    values(p_shop_id,p_customer_id,1,btrim(p_name),btrim(p_surname),phone,p_actor);
  insert into private.customer_identity_reservations(shop_id,blind_index,blind_key_version,customer_id)
    values(p_shop_id,blind,1,p_customer_id) on conflict(shop_id,blind_index) do nothing;
  if not exists(select 1 from private.customer_identity_reservations r where r.shop_id=p_shop_id and r.blind_index=blind and r.customer_id=p_customer_id) then
    raise exception 'customer registration invariant failed' using errcode='P0001';
  end if;
  insert into private.customer_identity_versions(shop_id,customer_id,version_no,id_ciphertext,encryption_key_version,blind_index,blind_key_version,verification_method,verified_by,verified_at,recorded_by)
    values(p_shop_id,p_customer_id,1,private.identity_encrypt(p_shop_id,p_customer_id,norm_id,1::smallint),1,blind,1,'physical_id_inspected',p_actor,clock_timestamp(),p_actor);
  perform set_config('avyl.customer_write','untrusted',true);
  perform set_config('avyl.customer_registration_credit_guard','untrusted',true);
  return jsonb_build_object('ok',true,'code','registered','customerId',p_customer_id,'replayed',false);
end
$function$;

create function public.worker_register_customer(
  p_shop_id uuid,p_customer_id uuid,p_name text,p_surname text,p_phone text,
  p_id_number text,p_identity_inspected boolean
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); member uuid; result jsonb;
begin
  if actor is null or p_shop_id is null or p_customer_id is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  select m.id into member from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor
    and m.role='worker' and m.revoked_at is null for share;
  if member is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  perform set_config('avyl.worker_customer_registration',p_shop_id::text||':'||p_customer_id::text,true);
  result:=public.register_customer(p_shop_id,p_customer_id,p_name,p_surname,p_phone,p_id_number,p_identity_inspected);
  perform set_config('avyl.worker_customer_registration','untrusted',true);
  return result;
end
$function$;

-- The existing credit-denial seed remains authoritative for every new customer;
-- the creator's active membership can now be either the Owner or Worker recorded by
-- the narrowly scoped registration RPC.
create or replace function private.seed_customer_credit_access_denied()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare membership_id uuid; request uuid:=gen_random_uuid();
begin
  if current_setting('avyl.customer_registration_credit_guard',true)
      is distinct from new.shop_id::text||':'||new.id::text then return new; end if;
  select m.id into membership_id from public.shop_memberships m
    where m.shop_id=new.shop_id and m.user_id=new.created_by and m.role in ('owner','worker') and m.revoked_at is null
    order by (m.role='owner') desc,m.created_at,m.id limit 1;
  if membership_id is null then raise exception 'customer registration membership required' using errcode='42501'; end if;
  perform set_config('avyl.customer_credit_access_write',new.shop_id::text||':'||new.id::text||':'||request::text,true);
  insert into private.customer_credit_access_decisions
    (shop_id,customer_id,version_no,request_id,credit_enabled,limit_cents,recorded_by,recorded_membership_id)
  values(new.shop_id,new.id,1,request,false,null,new.created_by,membership_id);
  perform set_config('avyl.customer_credit_access_write','untrusted',true);
  return new;
end
$function$;

revoke all on function public.worker_register_customer(uuid,uuid,text,text,text,text,boolean),
  private.register_customer_core(uuid,uuid,text,text,text,text,boolean,uuid) from public,anon,service_role;
grant execute on function public.worker_register_customer(uuid,uuid,text,text,text,text,boolean) to authenticated;

select private.assert_sprint13_2a_capabilities();

commit;
