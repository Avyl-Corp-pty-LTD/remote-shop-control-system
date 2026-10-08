begin;

create or replace function public.record_legacy_credit_balance(
  p_shop_id uuid,
  p_legacy_balance_id uuid,
  p_customer_id uuid,
  p_amount_cents text,
  p_known_issued_on text,
  p_cutover_due_on text
) returns jsonb
language plpgsql security definer set search_path=''
as $function$
declare
  actor uuid:=auth.uid();
  actor_membership uuid;
  amount bigint;
  prior public.credit_obligations;
  next_seq bigint;
  total numeric;
  due date;
  known_issue date;
  cutover_due date;
  basis text;
  written public.credit_obligations;
begin
  if actor is null or p_shop_id is null or p_legacy_balance_id is null or p_customer_id is null then
    return jsonb_build_object('ok',false,'code','not_authorized');
  end if;

  select m.id into actor_membership
  from public.shop_memberships m
  where m.shop_id=p_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null
  for share;
  if not found then return jsonb_build_object('ok',false,'code','not_authorized'); end if;

  begin amount:=private.parse_credit_cents(p_amount_cents);
  exception when others then return jsonb_build_object('ok',false,'code','amount_out_of_range'); end;
  if (p_known_issued_on is null)=(p_cutover_due_on is null) then
    return jsonb_build_object('ok',false,'code','invalid_legacy_balance');
  end if;

  -- Validate the exact wire representation before PostgreSQL's date parser.
  -- Parse only format-valid values here; time-relative insertion rules are
  -- deliberately deferred until after an existing fact has been checked.
  if p_known_issued_on is not null then
    if p_known_issued_on !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      return jsonb_build_object('ok',false,'code','invalid_legacy_balance');
    end if;
    begin
      known_issue:=p_known_issued_on::date;
      due:=known_issue+90;
    exception when others then
      return jsonb_build_object('ok',false,'code','invalid_legacy_balance');
    end;
    basis:='legacy_known_date';
    if not isfinite(known_issue) or not isfinite(due) then
      return jsonb_build_object('ok',false,'code','invalid_legacy_balance');
    end if;
  else
    if p_cutover_due_on !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      return jsonb_build_object('ok',false,'code','invalid_legacy_balance');
    end if;
    begin cutover_due:=p_cutover_due_on::date;
    exception when others then
      return jsonb_build_object('ok',false,'code','invalid_legacy_balance');
    end;
    due:=cutover_due;
    basis:='legacy_cutover_due_date';
    if not isfinite(due) then return jsonb_build_object('ok',false,'code','invalid_legacy_balance'); end if;
  end if;

  -- Serialize state-dependent writes before looking up the shop-scoped key.
  -- A historical immutable fact is replayable forever; the moving insertion
  -- window is only relevant when no canonical fact exists yet.
  perform private.customer_credit_lock(p_shop_id,p_customer_id);
  select * into prior
  from public.credit_obligations o
  where o.shop_id=p_shop_id and o.legacy_balance_id=p_legacy_balance_id;
  if found then
    if prior.source='legacy'
      and prior.shop_id=p_shop_id
      and prior.customer_id=p_customer_id
      and prior.legacy_balance_id=p_legacy_balance_id
      and prior.original_cents=amount
      and prior.ageing_basis=basis
      and prior.issued_on is not distinct from known_issue
      and prior.due_on=due
    then
      return jsonb_build_object('ok',true,'code','legacy_credit_recorded','ledgerSeq',prior.ledger_seq,
        'amountCents',prior.original_cents::text,'dueOn',prior.due_on,'replayed',true);
    end if;
    return jsonb_build_object('ok',false,'code','legacy_credit_conflict');
  end if;

  -- Only new facts are subject to today's issuance window.
  if (basis='legacy_known_date' and known_issue>CURRENT_DATE)
    or (basis='legacy_cutover_due_date' and (due<CURRENT_DATE or due>CURRENT_DATE+90))
  then
    return jsonb_build_object('ok',false,'code','invalid_legacy_balance');
  end if;
  if amount<=0 then return jsonb_build_object('ok',false,'code','invalid_legacy_balance'); end if;

  if not exists(select 1 from public.customers c where c.shop_id=p_shop_id and c.id=p_customer_id) then
    return jsonb_build_object('ok',false,'code','customer_unavailable');
  end if;
  -- Data-derived bootstrap boundary; later slices extend this predicate to
  -- sale and repayment allocation facts.
  if exists(select 1 from public.credit_obligations o
    where o.shop_id=p_shop_id and o.customer_id=p_customer_id and o.source='sale')
  then
    return jsonb_build_object('ok',false,'code','legacy_bootstrap_closed');
  end if;
  select coalesce(sum(o.original_cents::numeric),0::numeric) into total
  from public.credit_obligations o
  where o.shop_id=p_shop_id and o.customer_id=p_customer_id;
  if total+amount::numeric>9223372036854775807::numeric then
    return jsonb_build_object('ok',false,'code','credit_balance_out_of_range');
  end if;
  select coalesce(max(o.ledger_seq),0)+1 into next_seq
  from public.credit_obligations o
  where o.shop_id=p_shop_id and o.customer_id=p_customer_id;

  perform set_config('avyl.legacy_credit_write',p_shop_id::text||':'||p_customer_id::text||':'||p_legacy_balance_id::text,true);
  insert into public.credit_obligations(
    id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,
    legacy_balance_id,recorded_by,recorded_membership_id
  ) values (
    p_legacy_balance_id,p_shop_id,p_customer_id,next_seq,'legacy',basis,amount,known_issue,due,
    p_legacy_balance_id,actor,actor_membership
  ) returning * into written;
  return jsonb_build_object('ok',true,'code','legacy_credit_recorded','ledgerSeq',written.ledger_seq,
    'amountCents',written.original_cents::text,'dueOn',written.due_on,'replayed',false);
exception when unique_violation then
  return jsonb_build_object('ok',false,'code','legacy_credit_conflict');
end $function$;

revoke all on function public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text) from public,anon;
grant execute on function public.record_legacy_credit_balance(uuid,uuid,uuid,text,text,text) to authenticated;

commit;
