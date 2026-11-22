begin;

-- LUNA Owner Refund Policy: Return window options (3, 7 or 10 days).
--
-- Contract
--  * Owner-only (the existing owner_set_refund_policy_v1/v2 authority check) saves one of 3, 7 or 10
--    days with each new authoritative policy version. Anything else (including NULL) is invalid_policy.
--  * Existing policy versions are NEVER rewritten: they are immutable audit snapshots that earlier
--    refund authorizations and approval requests reference. Versions saved before this migration keep
--    whatever window they were saved with and keep being enforced with it. The CHECK below is NOT
--    VALID on purpose: it applies to every new version but does not validate (or rewrite) history.
--    No shop is silently given a new window; the Owner picks one the next time they save the policy.
--  * Day rule (documented, shop-local): the sale day is the Africa/Johannesburg calendar date of the
--    sale's server-stamped recorded_at; the return day is the Africa/Johannesburg calendar date of the
--    server clock when the refund is checked. A return is inside the window while
--    return_day - sale_day <= window days (a sale on the 1st with a 3-day window is inside through the
--    whole of the 4th and outside from 00:00 on the 5th). Wall-clock hours do not matter.
--  * The window governs ORDINARY DISCRETIONARY returns only. Statutory or otherwise protected reasons
--    (faulty goods, wrong item, service not provided, duplicate payment, consumer-rights claims, fraud)
--    are never pushed to Owner approval merely because the voluntary window passed. They still go
--    through every other policy, delegation, limit, cash-basis and Owner-approval check. An ordinary
--    return outside the window needs Owner approval (the existing escalation); an approval is a
--    decision, not a cash authorization, and still goes through the final server checks.

create function private.refund_local_date(p_instant timestamptz)
returns date language sql immutable parallel safe set search_path=''
as $function$
  select (p_instant at time zone 'Africa/Johannesburg')::date
$function$;
revoke all on function private.refund_local_date(timestamptz) from public,anon,authenticated,service_role;

create function private.refund_reason_is_voluntary(p_reason text)
returns boolean language sql immutable parallel safe set search_path=''
as $function$
  select p_reason is null or p_reason not in
    ('faulty_product','wrong_item','service_not_provided','duplicate_payment','consumer_rights','fraud')
$function$;
revoke all on function private.refund_reason_is_voluntary(text) from public,anon,authenticated,service_role;

alter table private.shop_refund_policies
  add constraint shop_refund_policy_return_window_options
  check(return_window_days in (3,7,10)) not valid;

do $patch$
declare src text; target regprocedure; old_text text; new_text text;
begin
  -- 1. Setter validation: only 3, 7 or 10 (and never NULL) for new policy versions.
  foreach target in array array[
    'public.owner_set_refund_policy_v1(uuid,integer,text,text,text,text[],text[],boolean,boolean,text[],text[],integer)'::regprocedure,
    'public.owner_set_refund_policy_v2(uuid,integer,text,text,text,text[],text[],boolean,boolean,text[],text[],integer,boolean)'::regprocedure]
  loop
    src:=pg_get_functiondef(target);
    old_text:='p_return_window_days not between 0 and 3650';
    new_text:='p_return_window_days is null or p_return_window_days not in (3,7,10)';
    if position(old_text in src)=0 then raise exception 'return_window_patch_anchor_missing:%',target; end if;
    execute replace(src,old_text,new_text);
  end loop;

  -- 2. Worker enforcement.
  target:='private.check_worker_refund_policy(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric)'::regprocedure;
  src:=pg_get_functiondef(target);
  old_text:='select ss.business_date into sale_date from public.sales s join public.shop_sessions ss
    on ss.shop_id=s.shop_id and ss.id=s.shop_session_id where s.shop_id=p_shop_id and s.id=p_sale_id;';
  new_text:='select private.refund_local_date(s.recorded_at) into sale_date from public.sales s
    where s.shop_id=p_shop_id and s.id=p_sale_id;';
  if position(old_text in src)=0 then raise exception 'return_window_patch_anchor_missing:sale_date_worker'; end if;
  src:=replace(src,old_text,new_text);
  old_text:='if p_business_date-sale_date>policy.return_window_days then escalation:=''outside_voluntary_return_window''; end if;';
  new_text:='if private.refund_reason_is_voluntary(p_reason)
    and private.refund_local_date(clock_timestamp())-sale_date>policy.return_window_days then
    escalation:=''outside_voluntary_return_window''; end if;';
  if position(old_text in src)=0 then raise exception 'return_window_patch_anchor_missing:window_worker'; end if;
  execute replace(src,old_text,new_text);

  -- 3. Owner enforcement.
  target:='private.check_owner_refund_policy_and_cash(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric)'::regprocedure;
  src:=pg_get_functiondef(target);
  old_text:='select ss.business_date into sale_date from public.sales s join public.shop_sessions ss
    on ss.shop_id=s.shop_id and ss.id=s.shop_session_id where s.shop_id=p_shop_id and s.id=p_sale_id;';
  new_text:='select private.refund_local_date(s.recorded_at) into sale_date from public.sales s
    where s.shop_id=p_shop_id and s.id=p_sale_id;';
  if position(old_text in src)=0 then raise exception 'return_window_patch_anchor_missing:sale_date_owner'; end if;
  src:=replace(src,old_text,new_text);
  old_text:='if p_business_date-sale_date>policy.return_window_days and not p_reason=any(policy.owner_approval_reasons) then';
  new_text:='if private.refund_reason_is_voluntary(p_reason)
      and private.refund_local_date(clock_timestamp())-sale_date>policy.return_window_days
      and not p_reason=any(policy.owner_approval_reasons) then';
  if position(old_text in src)=0 then raise exception 'return_window_patch_anchor_missing:window_owner'; end if;
  execute replace(src,old_text,new_text);
end
$patch$;

-- Server-computed explanation for one sale, so no client infers eligibility from sale age.
-- Read-only. Same-shop active Owner or Worker only; an unknown or other-shop sale is indistinguishable.
create function public.worker_refund_return_window_v1(p_shop_id uuid,p_sale_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); policy private.shop_refund_policies; sale_day date; return_day date;
  last_day date; protected text[]:=array['faulty_product','wrong_item','service_not_provided','duplicate_payment','consumer_rights','fraud'];
begin
  if actor is null or p_shop_id is null or p_sale_id is null
    or not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor
      and m.role in ('owner','worker') and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  select private.refund_local_date(s.recorded_at) into sale_day from public.sales s
    where s.shop_id=p_shop_id and s.id=p_sale_id;
  if sale_day is null then return jsonb_build_object('available',false,'code','sale_not_found'); end if;
  select p.* into policy from private.shop_refund_policies p where p.shop_id=p_shop_id
    and p.effective_at<=clock_timestamp() order by p.version_number desc limit 1;
  if policy.shop_id is null then return jsonb_build_object('available',false,'code','policy_not_configured'); end if;
  return_day:=private.refund_local_date(clock_timestamp());
  last_day:=sale_day+policy.return_window_days;
  return jsonb_build_object('available',true,'code','ok','windowDays',policy.return_window_days,
    'saleDay',sale_day,'returnDay',return_day,'lastVoluntaryDay',last_day,
    'withinWindow',return_day<=last_day,'protectedReasons',to_jsonb(protected));
end
$function$;
revoke all on function public.worker_refund_return_window_v1(uuid,uuid) from public,anon,service_role;
grant execute on function public.worker_refund_return_window_v1(uuid,uuid) to authenticated;

commit;
