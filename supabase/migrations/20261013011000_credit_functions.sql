begin;

-- Match Sprint 8 exact decimal-text parsing; reject signs, decimals and unsafe casts.
create function private.parse_credit_cents(value_text text) returns bigint
language plpgsql immutable set search_path=''
as $function$
declare n numeric;
begin
  if value_text is null or value_text !~ '^(0|[1-9][0-9]{0,18})$' then raise exception 'amount_out_of_range' using errcode='22003'; end if;
  n := value_text::numeric;
  if n > 9223372036854775807::numeric then raise exception 'amount_out_of_range' using errcode='22003'; end if;
  return n::bigint;
end $function$;

create function private.customer_credit_lock(target_shop uuid,target_customer uuid) returns void
language sql volatile set search_path=''
as $function$ select pg_advisory_xact_lock(hashtextextended(target_shop::text||':'||target_customer::text,0)) $function$;

create function private.effective_credit_limit(target_shop uuid,target_customer uuid) returns bigint
language sql stable security definer set search_path=''
as $function$
 select coalesce(
   (select l.limit_cents from public.customer_credit_limits l where l.shop_id=target_shop and l.customer_id=target_customer order by l.version_no desc limit 1),
   (select p.default_limit_cents from public.credit_policies p where p.shop_id=target_shop order by p.version_no desc limit 1)
 )
$function$;

create function private.credit_position_current(target_shop uuid,target_customer uuid)
returns table(effective_limit bigint,outstanding numeric,headroom numeric)
language sql stable security definer set search_path=''
as $function$
 select private.effective_credit_limit(target_shop,target_customer),
        coalesce((select sum(o.original_cents::numeric) from public.credit_obligations o where o.shop_id=target_shop and o.customer_id=target_customer),0::numeric),
        greatest(coalesce(private.effective_credit_limit(target_shop,target_customer)::numeric,0::numeric)
          - coalesce((select sum(o.original_cents::numeric) from public.credit_obligations o where o.shop_id=target_shop and o.customer_id=target_customer),0::numeric),0::numeric)
$function$;

-- Write-side snapshot primitive: acquire the shared Sprint 9 customer lock,
-- then issue a fresh SQL statement for the committed position.
create function private.locked_customer_credit_position(target_shop uuid,target_customer uuid)
returns table(effective_limit bigint,outstanding numeric,headroom numeric)
language plpgsql volatile security definer set search_path=''
as $function$
begin
  perform private.customer_credit_lock(target_shop,target_customer);
  return query select p.effective_limit,p.outstanding,p.headroom from private.credit_position_current(target_shop,target_customer) p;
end $function$;

create function private.seed_default_credit_policy() returns trigger
language plpgsql security definer set search_path=''
as $function$
declare next_version integer; policy_request uuid:=gen_random_uuid();
begin
  if new.role <> 'owner' or new.revoked_at is not null then return new; end if;
  if exists(select 1 from public.credit_policies p where p.shop_id=new.shop_id) then return new; end if;
  select coalesce(max(p.version_no),0)+1 into next_version from public.credit_policies p where p.shop_id=new.shop_id;
  perform set_config('avyl.credit_policy_write',new.shop_id::text||':'||policy_request::text,true);
  insert into public.credit_policies(shop_id,version_no,request_id,default_limit_cents,recorded_by,recorded_membership_id)
  values(new.shop_id,next_version,policy_request,20000,new.user_id,new.id);
  return new;
end $function$;
create trigger seed_shop_credit_policy after insert on public.shop_memberships for each row execute function private.seed_default_credit_policy();

-- Existing shops receive a truthful initial version attributed to an active Owner.
do $function$
declare seed_row record; request uuid;
begin
  for seed_row in
    select s.id as shop_id,m.user_id,m.id as membership_id
    from public.shops s
    join lateral (select sm.user_id,sm.id from public.shop_memberships sm where sm.shop_id=s.id and sm.role='owner' and sm.revoked_at is null order by sm.created_at,sm.id limit 1) m on true
    where not exists(select 1 from public.credit_policies p where p.shop_id=s.id)
  loop
    request:=gen_random_uuid();
    perform set_config('avyl.credit_policy_write',seed_row.shop_id::text||':'||request::text,true);
    insert into public.credit_policies(shop_id,version_no,request_id,default_limit_cents,recorded_by,recorded_membership_id)
    values(seed_row.shop_id,1,request,20000,seed_row.user_id,seed_row.membership_id);
  end loop;
end $function$;

create function public.set_credit_policy(p_shop_id uuid,p_request_id uuid,p_default_limit_cents text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); actor_membership uuid; amount bigint; prior public.credit_policies; next_version integer; written public.credit_policies;
begin
  if actor is null or p_shop_id is null or p_request_id is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  select m.id into actor_membership from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null for share;
  if not found then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  begin amount:=private.parse_credit_cents(p_default_limit_cents); exception when others then return jsonb_build_object('ok',false,'code','amount_out_of_range'); end;
  perform 1 from public.shops s where s.id=p_shop_id for update;
  if not found then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  select * into prior from public.credit_policies p where p.shop_id=p_shop_id and p.request_id=p_request_id;
  if found then
    if prior.default_limit_cents=amount then return jsonb_build_object('ok',true,'code','credit_policy_set','version',prior.version_no,'defaultLimitCents',prior.default_limit_cents::text,'replayed',true); end if;
    return jsonb_build_object('ok',false,'code','credit_policy_conflict');
  end if;
  select coalesce(max(p.version_no),0)+1 into next_version from public.credit_policies p where p.shop_id=p_shop_id;
  perform set_config('avyl.credit_policy_write',p_shop_id::text||':'||p_request_id::text,true);
  insert into public.credit_policies(shop_id,version_no,request_id,default_limit_cents,recorded_by,recorded_membership_id)
  values(p_shop_id,next_version,p_request_id,amount,actor,actor_membership) returning * into written;
  return jsonb_build_object('ok',true,'code','credit_policy_set','version',written.version_no,'defaultLimitCents',written.default_limit_cents::text,'replayed',false);
end $function$;

create function public.set_customer_credit_limit(p_shop_id uuid,p_customer_id uuid,p_request_id uuid,p_limit_cents text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); actor_membership uuid; amount bigint; prior public.customer_credit_limits; next_version integer; written public.customer_credit_limits;
begin
  if actor is null or p_shop_id is null or p_customer_id is null or p_request_id is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  select m.id into actor_membership from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null for share;
  if not found then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  begin amount:=private.parse_credit_cents(p_limit_cents); exception when others then return jsonb_build_object('ok',false,'code','amount_out_of_range'); end;
  perform private.customer_credit_lock(p_shop_id,p_customer_id);
  if not exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then return jsonb_build_object('ok',false,'code','customer_unavailable'); end if;
  select * into prior from public.customer_credit_limits l where l.shop_id=p_shop_id and l.customer_id=p_customer_id and l.request_id=p_request_id;
  if found then
    if prior.limit_cents=amount then return jsonb_build_object('ok',true,'code','customer_credit_limit_set','version',prior.version_no,'limitCents',prior.limit_cents::text,'replayed',true); end if;
    return jsonb_build_object('ok',false,'code','customer_credit_limit_conflict');
  end if;
  select coalesce(max(l.version_no),0)+1 into next_version from public.customer_credit_limits l where l.shop_id=p_shop_id and l.customer_id=p_customer_id;
  perform set_config('avyl.customer_credit_limit_write',p_shop_id::text||':'||p_customer_id::text||':'||p_request_id::text,true);
  insert into public.customer_credit_limits(shop_id,customer_id,version_no,request_id,limit_cents,recorded_by,recorded_membership_id)
  values(p_shop_id,p_customer_id,next_version,p_request_id,amount,actor,actor_membership) returning * into written;
  return jsonb_build_object('ok',true,'code','customer_credit_limit_set','version',written.version_no,'limitCents',written.limit_cents::text,'replayed',false);
end $function$;

create function public.record_legacy_credit_balance(
  p_shop_id uuid,p_legacy_balance_id uuid,p_customer_id uuid,p_amount_cents text,p_known_issued_on date,p_cutover_due_on date
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); actor_membership uuid; amount bigint; prior public.credit_obligations; next_seq bigint; total numeric; due date; written public.credit_obligations;
begin
  if actor is null or p_shop_id is null or p_legacy_balance_id is null or p_customer_id is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  select m.id into actor_membership from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null for share;
  if not found then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  begin amount:=private.parse_credit_cents(p_amount_cents); exception when others then return jsonb_build_object('ok',false,'code','amount_out_of_range'); end;
  if amount<=0 or (p_known_issued_on is null)=(p_cutover_due_on is null) then return jsonb_build_object('ok',false,'code','invalid_legacy_balance'); end if;
  begin due:=case when p_known_issued_on is not null then p_known_issued_on+90 else p_cutover_due_on end;
  exception when others then return jsonb_build_object('ok',false,'code','invalid_legacy_balance'); end;
  perform private.customer_credit_lock(p_shop_id,p_customer_id);
  if not exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then return jsonb_build_object('ok',false,'code','customer_unavailable'); end if;
  select * into prior from public.credit_obligations o where o.shop_id=p_shop_id and o.legacy_balance_id=p_legacy_balance_id;
  if found then
    if prior.customer_id=p_customer_id and prior.original_cents=amount and prior.issued_on is not distinct from p_known_issued_on and prior.due_on=due then
      return jsonb_build_object('ok',true,'code','legacy_credit_recorded','ledgerSeq',prior.ledger_seq,'amountCents',prior.original_cents::text,'dueOn',prior.due_on,'replayed',true);
    end if;
    return jsonb_build_object('ok',false,'code','legacy_credit_conflict');
  end if;
  -- Data-derived bootstrap boundary: legacy imports remain possible before real
  -- credit activity. Sprint 9.3/9.4 extend this predicate to sale/allocations.
  if exists(select 1 from public.credit_obligations o where o.shop_id=p_shop_id and o.customer_id=p_customer_id and o.source='sale') then
    return jsonb_build_object('ok',false,'code','legacy_bootstrap_closed');
  end if;
  select coalesce(sum(o.original_cents::numeric),0::numeric) into total from public.credit_obligations o where o.shop_id=p_shop_id and o.customer_id=p_customer_id;
  if total+amount::numeric>9223372036854775807::numeric then return jsonb_build_object('ok',false,'code','credit_balance_out_of_range'); end if;
  select coalesce(max(o.ledger_seq),0)+1 into next_seq from public.credit_obligations o where o.shop_id=p_shop_id and o.customer_id=p_customer_id;
  perform set_config('avyl.legacy_credit_write',p_shop_id::text||':'||p_customer_id::text||':'||p_legacy_balance_id::text,true);
  insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id)
  values(p_legacy_balance_id,p_shop_id,p_customer_id,next_seq,'legacy',case when p_known_issued_on is null then 'legacy_cutover_due_date' else 'legacy_known_date' end,amount,p_known_issued_on,due,p_legacy_balance_id,actor,actor_membership)
  returning * into written;
  return jsonb_build_object('ok',true,'code','legacy_credit_recorded','ledgerSeq',written.ledger_seq,'amountCents',written.original_cents::text,'dueOn',written.due_on,'replayed',false);
exception when unique_violation then
  -- The shop-scoped legacy UUID is also the final race-safe uniqueness guard.
  -- Map a cross-customer/replayed contender without exposing constraint details.
  return jsonb_build_object('ok',false,'code','legacy_credit_conflict');
end $function$;

create function private.read_customer_credit_position(target_shop uuid)
returns table(shop_id uuid,customer_id uuid,effective_limit_cents text,outstanding_cents text,available_headroom_cents text,limit_configured boolean)
language sql stable security definer set search_path=''
as $function$
 select c.shop_id,c.id,p.effective_limit::text,p.outstanding::text,p.headroom::text,(p.effective_limit is not null)
 from public.customers c cross join lateral private.credit_position_current(c.shop_id,c.id) p
 where (target_shop is null or c.shop_id=target_shop)
   and exists(select 1 from public.shop_memberships m where m.shop_id=c.shop_id and m.user_id=auth.uid() and m.revoked_at is null)
$function$;

create function private.read_credit_obligations(target_shop uuid)
returns table(shop_id uuid,customer_id uuid,obligation_id uuid,ledger_seq bigint,source text,ageing_basis text,display_kind text,original_cents text,issued_on date,due_on date,recorded_at timestamptz)
language sql stable security definer set search_path=''
as $function$
 select o.shop_id,o.customer_id,o.id,o.ledger_seq,o.source,o.ageing_basis,
   case when o.ageing_basis='legacy_cutover_due_date' then 'legacy_opening_balance' else o.source end,
   o.original_cents::text,o.issued_on,o.due_on,o.recorded_at
 from public.credit_obligations o
 where (target_shop is null or o.shop_id=target_shop)
   and exists(select 1 from public.shop_memberships m where m.shop_id=o.shop_id and m.user_id=auth.uid() and m.revoked_at is null)
$function$;

create view public.customer_credit_position_view with (security_invoker=true) as select (r).* from private.read_customer_credit_position(null::uuid) r;
create view public.credit_obligation_view with (security_invoker=true) as select (r).* from private.read_credit_obligations(null::uuid) r;
revoke all on public.customer_credit_position_view,public.credit_obligation_view from public,anon,authenticated,service_role;
grant select on public.customer_credit_position_view,public.credit_obligation_view to authenticated;

revoke all on function private.parse_credit_cents(text),private.customer_credit_lock(uuid,uuid),private.effective_credit_limit(uuid,uuid),private.credit_position_current(uuid,uuid),private.locked_customer_credit_position(uuid,uuid),private.seed_default_credit_policy(),private.guard_credit_fact_insert(),private.reject_credit_truncate(),private.read_customer_credit_position(uuid),private.read_credit_obligations(uuid) from public,anon,authenticated,service_role;
grant execute on function private.read_customer_credit_position(uuid),private.read_credit_obligations(uuid) to authenticated;
revoke all on function public.set_credit_policy(uuid,uuid,text),public.set_customer_credit_limit(uuid,uuid,uuid,text),public.record_legacy_credit_balance(uuid,uuid,uuid,text,date,date) from public,anon;
grant execute on function public.set_credit_policy(uuid,uuid,text),public.set_customer_credit_limit(uuid,uuid,uuid,text),public.record_legacy_credit_balance(uuid,uuid,uuid,text,date,date) to authenticated;

commit;
