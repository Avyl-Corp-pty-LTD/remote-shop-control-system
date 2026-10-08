begin;

-- Keep date facts finite and internally truthful. Current-date boundaries are
-- enforced by the trusted writer, since CHECK constraints must be immutable.
alter table public.credit_obligations
  drop constraint credit_obligations_check1,
  add constraint credit_obligations_finite_dates_check
    check (isfinite(due_on) and (issued_on is null or isfinite(issued_on))),
  add constraint credit_obligations_chronology_check check (
    (ageing_basis = 'legacy_known_date' and issued_on is not null and isfinite(issued_on)
      and isfinite(due_on) and due_on = issued_on + 90)
    or (ageing_basis = 'legacy_cutover_due_date' and issued_on is null and isfinite(due_on))
    or (ageing_basis = 'sale_issue' and issued_on is not null and isfinite(issued_on)
      and isfinite(due_on) and due_on >= issued_on)
  );

-- A first Owner insert may race another first Owner insert. Only the expected
-- canonical (shop, version 1, R200) conflict is harmless; corrupt initialization
-- state fails closed so it cannot make the membership look valid.
create or replace function private.seed_default_credit_policy() returns trigger
language plpgsql security definer set search_path=''
as $function$
declare policy_request uuid:=gen_random_uuid(); initial_limit bigint;
begin
  if new.role <> 'owner' or new.revoked_at is not null then return new; end if;

  select p.default_limit_cents into initial_limit
  from public.credit_policies p
  where p.shop_id=new.shop_id and p.version_no=1;
  if found then
    if initial_limit=20000 then return new; end if;
    raise exception 'credit policy initialization invariant failed' using errcode='55000';
  end if;
  if exists(select 1 from public.credit_policies p where p.shop_id=new.shop_id) then
    raise exception 'credit policy initialization invariant failed' using errcode='55000';
  end if;

  perform set_config('avyl.credit_policy_write',new.shop_id::text||':'||policy_request::text,true);
  insert into public.credit_policies(shop_id,version_no,request_id,default_limit_cents,recorded_by,recorded_membership_id)
  values(new.shop_id,1,policy_request,20000,new.user_id,new.id)
  on conflict (shop_id,version_no) do nothing;

  -- This is a fresh statement after a possible unique-index wait. It accepts
  -- only the canonical row created by this or the competing transaction.
  select p.default_limit_cents into initial_limit
  from public.credit_policies p
  where p.shop_id=new.shop_id and p.version_no=1;
  if not found or initial_limit<>20000 then
    raise exception 'credit policy initialization invariant failed' using errcode='55000';
  end if;
  return new;
end $function$;

drop function public.record_legacy_credit_balance(uuid,uuid,uuid,text,date,date);

create function public.record_legacy_credit_balance(
  p_shop_id uuid,p_legacy_balance_id uuid,p_customer_id uuid,p_amount_cents text,p_known_issued_on text,p_cutover_due_on text
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); actor_membership uuid; amount bigint; prior public.credit_obligations; next_seq bigint; total numeric; due date; known_issue date; cutover_due date; written public.credit_obligations;
begin
  if actor is null or p_shop_id is null or p_legacy_balance_id is null or p_customer_id is null then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  select m.id into actor_membership from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null for share;
  if not found then return jsonb_build_object('ok',false,'code','not_authorized'); end if;
  begin amount:=private.parse_credit_cents(p_amount_cents); exception when others then return jsonb_build_object('ok',false,'code','amount_out_of_range'); end;
  if amount<=0 or (p_known_issued_on is null)=(p_cutover_due_on is null) then return jsonb_build_object('ok',false,'code','invalid_legacy_balance'); end if;

  if p_known_issued_on is not null then
    begin known_issue:=p_known_issued_on::date;
    exception when others then return jsonb_build_object('ok',false,'code','invalid_legacy_balance'); end;
    if not isfinite(known_issue) or known_issue>CURRENT_DATE then
      return jsonb_build_object('ok',false,'code','invalid_legacy_balance');
    end if;
    begin due:=known_issue+90;
    exception when others then return jsonb_build_object('ok',false,'code','invalid_legacy_balance'); end;
    if not isfinite(due) then return jsonb_build_object('ok',false,'code','invalid_legacy_balance'); end if;
  else
    begin cutover_due:=p_cutover_due_on::date;
    exception when others then return jsonb_build_object('ok',false,'code','invalid_legacy_balance'); end;
    due:=cutover_due;
    if not isfinite(due) or due<CURRENT_DATE or due>CURRENT_DATE+90 then
      return jsonb_build_object('ok',false,'code','invalid_legacy_balance');
    end if;
  end if;

  perform private.customer_credit_lock(p_shop_id,p_customer_id);
  if not exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then return jsonb_build_object('ok',false,'code','customer_unavailable'); end if;
  select * into prior from public.credit_obligations o where o.shop_id=p_shop_id and o.legacy_balance_id=p_legacy_balance_id;
  if found then
    if prior.customer_id=p_customer_id and prior.original_cents=amount and prior.issued_on is not distinct from known_issue and prior.due_on=due then
      return jsonb_build_object('ok',true,'code','legacy_credit_recorded','ledgerSeq',prior.ledger_seq,'amountCents',prior.original_cents::text,'dueOn',prior.due_on,'replayed',true);
    end if;
    return jsonb_build_object('ok',false,'code','legacy_credit_conflict');
  end if;
  -- Data-derived bootstrap boundary; later slices extend this predicate to
  -- sale and repayment allocation facts.
  if exists(select 1 from public.credit_obligations o where o.shop_id=p_shop_id and o.customer_id=p_customer_id and o.source='sale') then
    return jsonb_build_object('ok',false,'code','legacy_bootstrap_closed');
  end if;
  select coalesce(sum(o.original_cents::numeric),0::numeric) into total from public.credit_obligations o where o.shop_id=p_shop_id and o.customer_id=p_customer_id;
  if total+amount::numeric>9223372036854775807::numeric then return jsonb_build_object('ok',false,'code','credit_balance_out_of_range'); end if;
  select coalesce(max(o.ledger_seq),0)+1 into next_seq from public.credit_obligations o where o.shop_id=p_shop_id and o.customer_id=p_customer_id;
  perform set_config('avyl.legacy_credit_write',p_shop_id::text||':'||p_customer_id::text||':'||p_legacy_balance_id::text,true);
  insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id)
  values(p_legacy_balance_id,p_shop_id,p_customer_id,next_seq,'legacy',case when known_issue is null then 'legacy_cutover_due_date' else 'legacy_known_date' end,amount,known_issue,due,p_legacy_balance_id,actor,actor_membership)
  returning * into written;
  return jsonb_build_object('ok',true,'code','legacy_credit_recorded','ledgerSeq',written.ledger_seq,'amountCents',written.original_cents::text,'dueOn',written.due_on,'replayed',false);
exception when unique_violation then
  return jsonb_build_object('ok',false,'code','legacy_credit_conflict');
end $function$;

revoke all on function private.seed_default_credit_policy() from public,anon,authenticated,service_role;
revoke all on function public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text) from public,anon;
grant execute on function public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text) to authenticated;

commit;
