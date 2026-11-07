begin;

create function private.check_owner_refund_policy_and_cash(
  p_shop_id uuid,p_actor uuid,p_session_id uuid,p_business_date date,p_sale_id uuid,
  p_reason text,p_payload jsonb,p_cash_amount numeric,p_card_funded_amount numeric
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare policy private.shop_refund_policies; sale_date date; basis record; movement_net numeric:=0;
  reserved_cash numeric:=0; used_shop numeric:=0; condition_item jsonb;
begin
  if p_cash_amount<0 or p_card_funded_amount<0 or p_cash_amount>9223372036854775807::numeric then
    return jsonb_build_object('ok',false,'code','amount_out_of_range'); end if;
  select p.* into policy from private.shop_refund_policies p where p.shop_id=p_shop_id and p.effective_at<=clock_timestamp()
    order by p.version_number desc limit 1;
  select ss.business_date into sale_date from public.sales s join public.shop_sessions ss
    on ss.shop_id=s.shop_id and ss.id=s.shop_session_id where s.shop_id=p_shop_id and s.id=p_sale_id;
  if sale_date is null then return jsonb_build_object('ok',false,'code','sale_not_found'); end if;
  if policy.shop_id is not null then
    if p_reason=any(policy.blocked_reasons) then return jsonb_build_object('ok',false,'code','refund_reason_blocked'); end if;
    if not (p_reason=any(policy.allowed_reasons) or p_reason=any(policy.owner_approval_reasons)) then
      return jsonb_build_object('ok',false,'code','refund_reason_not_allowed'); end if;
    if p_business_date-sale_date>policy.return_window_days and not p_reason=any(policy.owner_approval_reasons) then
      return jsonb_build_object('ok',false,'code','owner_approval_required'); end if;
    if p_card_funded_amount>0 and not policy.allow_card_funded_cash then
      return jsonb_build_object('ok',false,'code','card_cash_refund_not_permitted'); end if;
    for condition_item in select value from jsonb_array_elements(p_payload->'lines') x(value) loop
      if not (condition_item->>'returnDisposition'=any(policy.allowed_conditions)) then
        return jsonb_build_object('ok',false,'code','refund_return_condition_not_allowed'); end if;
      if policy.require_return and condition_item->>'returnDisposition' not in ('returned_sellable','returned_damaged','returned_expired') then
        return jsonb_build_object('ok',false,'code','physical_return_required'); end if;
    end loop;
    select coalesce(sum(a.policy_cash_amount_cents::numeric),0) into used_shop from private.sale_refund_authorizations a
      where a.shop_id=p_shop_id and a.policy_business_date=p_business_date and a.current_state<>'cancelled';
    select used_shop+coalesce(sum(r.requested_cash_cents::numeric),0) into used_shop from private.sale_refund_approval_requests r
      where r.shop_id=p_shop_id and r.business_date=p_business_date and r.state in ('pending','approved');
    if used_shop+p_cash_amount>policy.shop_daily_cents then
      return jsonb_build_object('ok',false,'code','shop_daily_refund_limit_exceeded'); end if;
  end if;
  if p_cash_amount>0 then
    select * into basis from private.cash_session_basis(p_shop_id,p_session_id);
    if basis.basis_cents is null or basis.basis_source in ('none','carried_uncounted') then
      return jsonb_build_object('ok',false,'code','cash_basis_unavailable'); end if;
    select coalesce(sum(m.delta_cents::numeric),0) into movement_net from public.cash_movements m
      where m.shop_id=p_shop_id and m.shop_session_id=p_session_id;
    select coalesce(sum(l.tender_reversal_cents::numeric+l.reimbursement_cents::numeric),0) into reserved_cash
      from private.sale_refund_authorizations a join private.sale_refund_authorization_legs l
        on l.shop_id=a.shop_id and l.authorization_id=a.id
      where a.shop_id=p_shop_id and a.authorization_session_id=p_session_id
        and a.current_state in ('authorized','executing','executed') and l.method='cash';
    select reserved_cash+coalesce(sum(r.requested_cash_cents::numeric),0) into reserved_cash
      from private.sale_refund_approval_requests r where r.shop_id=p_shop_id and r.shop_session_id=p_session_id
        and r.state in ('pending','approved');
    if basis.basis_cents::numeric+movement_net-reserved_cash<p_cash_amount then
      return jsonb_build_object('ok',false,'code','expected_till_cash_insufficient'); end if;
  end if;
  return jsonb_build_object('ok',true,'policyVersion',policy.version_number,'cardCashAllowed',coalesce(policy.allow_card_funded_cash,false));
end
$function$;
revoke all on function private.check_owner_refund_policy_and_cash(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric) from public,anon,authenticated,service_role;
insert into private.refund_consumer_registry(consumer_signature,classification)
values ('private.check_owner_refund_policy_and_cash(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric)','canonical_writer')
on conflict(consumer_signature) do update set classification=excluded.classification;

do $owner_policy_writer$
declare source text; old_hash text; new_hash text; capabilities text;
begin
  old_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure),'sha256'),'hex');
  source:=pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure);
  source:=replace(source,
    'policy_check:=private.check_owner_refund_cash_capacity(shop,op.shop_session_id,c_cash+c_card+reimb_cash);',
    'policy_check:=private.check_owner_refund_policy_and_cash(shop,actor,op.shop_session_id,session_row.business_date,saleid,reason,payload,c_cash+c_card+reimb_cash,c_card);');
  source:=replace(source,
    'if policy_check->>''ok''<>''true'' then return private.finish_operation(shop,opid,''rejected'',policy_check->>''code'',''{}''); end if;
    if c_card>0 and not coalesce((policy_check->>''cardCashAllowed'')::boolean,false) then
      return private.finish_operation(shop,opid,''rejected'',''card_cash_refund_not_permitted'',''{}''); end if;',
    'if policy_check->>''ok''<>''true'' then return private.finish_operation(shop,opid,''rejected'',policy_check->>''code'',''{}''); end if;
    if c_card>0 and not coalesce((policy_check->>''cardCashAllowed'')::boolean,false) then
      return private.finish_operation(shop,opid,''rejected'',''card_cash_refund_not_permitted'',''{}''); end if;
    policy_version_value:=nullif(policy_check->>''policyVersion'','''')::integer;');
  if position('private.check_owner_refund_policy_and_cash' in source)=0
    or position('policy_version_value:=nullif(policy_check->>''policyVersion''' in source)=0 then
    raise exception 'owner_refund_policy_writer_patch_incomplete'; end if;
  execute source;
  new_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure),'sha256'),'hex');
  capabilities:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  capabilities:=replace(capabilities,old_hash,new_hash);
  if position(new_hash in capabilities)=0 then raise exception 'owner_refund_policy_capability_repin_failed'; end if;
  execute capabilities;
end
$owner_policy_writer$;

select private.assert_sprint13_2b_capabilities();
select private.assert_refund_consumer_registry();
commit;
