begin;

-- New authorizations in the product workflow pay every monetary refund from
-- shop cash. Preserve the payout method already stored on legacy plans.
alter table private.sale_refund_authorizations
  add column cash_payout_only boolean not null default false;
alter table private.sale_refund_authorizations
  drop constraint sale_refund_policy_snapshot_shape;
alter table private.sale_refund_authorizations
  add constraint sale_refund_policy_snapshot_shape check (
    (policy_version is not null and cash_payout_only and policy_business_date is not null and policy_cash_amount_cents is not null)
    or (policy_version is null and not cash_payout_only and policy_business_date is null and policy_cash_amount_cents is null)
    or (policy_version is null and cash_payout_only and policy_business_date is not null and policy_cash_amount_cents is not null)
  );

create function private.check_owner_refund_cash_capacity(p_shop_id uuid,p_session_id uuid,p_amount numeric)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare basis record; movement_net numeric:=0; reserved_cash numeric:=0; policy private.shop_refund_policies;
begin
  if p_amount<0 or p_amount>9223372036854775807::numeric then
    return jsonb_build_object('ok',false,'code','amount_out_of_range');
  end if;
  select p.* into policy from private.shop_refund_policies p
    where p.shop_id=p_shop_id and p.effective_at<=clock_timestamp()
    order by p.version_number desc limit 1;
  if p_amount=0 then
    return jsonb_build_object('ok',true,'cardCashAllowed',coalesce(policy.allow_card_funded_cash,false));
  end if;
  select * into basis from private.cash_session_basis(p_shop_id,p_session_id);
  if basis.basis_cents is null or basis.basis_source in ('none','carried_uncounted') then
    return jsonb_build_object('ok',false,'code','cash_basis_unavailable');
  end if;
  select coalesce(sum(m.delta_cents::numeric),0) into movement_net
    from public.cash_movements m where m.shop_id=p_shop_id and m.shop_session_id=p_session_id;
  select coalesce(sum(l.tender_reversal_cents::numeric+l.reimbursement_cents::numeric),0) into reserved_cash
    from private.sale_refund_authorizations a
    join private.sale_refund_authorization_legs l on l.shop_id=a.shop_id and l.authorization_id=a.id
    where a.shop_id=p_shop_id and a.authorization_session_id=p_session_id
      and a.current_state in ('authorized','executing','executed') and l.method='cash';
  select reserved_cash+coalesce(sum(r.requested_cash_cents::numeric),0) into reserved_cash
    from private.sale_refund_approval_requests r where r.shop_id=p_shop_id and r.shop_session_id=p_session_id
      and r.state in ('pending','approved');
  if basis.basis_cents::numeric+movement_net-reserved_cash<p_amount then
    return jsonb_build_object('ok',false,'code','expected_till_cash_insufficient');
  end if;
  return jsonb_build_object('ok',true,'cardCashAllowed',coalesce(policy.allow_card_funded_cash,false));
end
$function$;
revoke all on function private.check_owner_refund_cash_capacity(uuid,uuid,numeric) from public,anon,authenticated,service_role;

-- Extend the canonical writer in place. All sale, credit, stock, revision,
-- provenance and idempotency validation remains in its accepted transaction.
do $cash_only_writer$
declare
  source text;
  auth_old_hash text;
  auth_new_hash text;
  plan_old_hash text;
  plan_new_hash text;
  capability_source text;
begin
  auth_old_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure),'sha256'),'hex');
  plan_old_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.assert_refund_plan(uuid,uuid)'::regprocedure),'sha256'),'hex');
  source:=pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure);
  source:=replace(source,
    '  if op.actor_role=''worker'' then
    if reimb_card<>0 then return private.finish_operation(shop,opid,''rejected'',''cash_only_refund_required'',''{}''); end if;
    policy_check:=private.check_worker_refund_policy(shop,actor,op.shop_session_id,session_row.business_date,saleid,
      reason,payload,c_cash+c_card+reimb_cash+reimb_card,c_card);
    if policy_check->>''decision''=''reject'' then
      return private.finish_operation(shop,opid,''rejected'',coalesce(policy_check->>''code'',''refund_policy_denied''),''{}'');
    elsif policy_check->>''decision''=''pending'' then
      return private.finish_operation(shop,opid,''accepted'',''refund_approval_pending'',jsonb_build_object(''entity_refs'',jsonb_build_array(jsonb_build_object(''type'',''refund_approval_request'',''id'',policy_check->>''requestId''))));
    end if;
    policy_version_value:=(policy_check->>''policyVersion'')::integer;
  end if;',
    '  if reimb_card<>0 then return private.finish_operation(shop,opid,''rejected'',''cash_only_refund_required'',''{}''); end if;
  if op.actor_role=''worker'' then
    policy_check:=private.check_worker_refund_policy(shop,actor,op.shop_session_id,session_row.business_date,saleid,
      reason,payload,c_cash+c_card+reimb_cash+reimb_card,c_card);
    if policy_check->>''decision''=''reject'' then
      return private.finish_operation(shop,opid,''rejected'',coalesce(policy_check->>''code'',''refund_policy_denied''),''{}'');
    elsif policy_check->>''decision''=''pending'' then
      return private.finish_operation(shop,opid,''accepted'',''refund_approval_pending'',jsonb_build_object(''entity_refs'',jsonb_build_array(jsonb_build_object(''type'',''refund_approval_request'',''id'',policy_check->>''requestId''))));
    end if;
    policy_version_value:=(policy_check->>''policyVersion'')::integer;
  else
    policy_check:=private.check_owner_refund_cash_capacity(shop,op.shop_session_id,c_cash+c_card+reimb_cash);
    if policy_check->>''ok''<>''true'' then return private.finish_operation(shop,opid,''rejected'',policy_check->>''code'',''{}''); end if;
    if c_card>0 and not coalesce((policy_check->>''cardCashAllowed'')::boolean,false) then
      return private.finish_operation(shop,opid,''rejected'',''card_cash_refund_not_permitted'',''{}''); end if;
  end if;');
  source:=replace(source,
    'reimb_cash_cents,reimb_card_cents,stock_effect_ack,reason_code,authorized_at,expires_at,creation_xid,current_state,state_seq,policy_version,policy_business_date,policy_cash_amount_cents)',
    'reimb_cash_cents,reimb_card_cents,stock_effect_ack,reason_code,authorized_at,expires_at,creation_xid,current_state,state_seq,policy_version,policy_business_date,policy_cash_amount_cents,cash_payout_only)');
  source:=replace(source,
    'reduction::bigint,reimb_cash::bigint,reimb_card::bigint,ack,reason,created_at,created_at+interval ''24 hours'',creation,''authorized'',0,policy_version_value,case when policy_version_value is null then null else session_row.business_date end,case when policy_version_value is null then null else (c_cash+c_card+reimb_cash+reimb_card)::bigint end);',
    'reduction::bigint,reimb_cash::bigint,reimb_card::bigint,ack,reason,created_at,created_at+interval ''24 hours'',creation,''authorized'',0,policy_version_value,session_row.business_date,(c_cash+c_card+reimb_cash+reimb_card)::bigint,true);');
  source:=replace(source,
    'if c_cash+reimb_cash>0 then insert into private.sale_refund_authorization_legs',
    'if c_cash+c_card+reimb_cash>0 then insert into private.sale_refund_authorization_legs');
  source:=replace(source,
    'values(shop,authid,saleid,''cash'',case when policy_version_value is null then c_cash::bigint else (c_cash+c_card)::bigint end,reimb_cash::bigint,creation); end if;',
    'values(shop,authid,saleid,''cash'',(c_cash+c_card)::bigint,reimb_cash::bigint,creation); end if;');
  source:=replace(source,
    'if policy_version_value is null and c_card+reimb_card>0 then insert into private.sale_refund_authorization_legs',
    'if false and c_card+reimb_card>0 then insert into private.sale_refund_authorization_legs');
  if position('private.check_owner_refund_cash_capacity' in source)=0
    or position('policy_cash_amount_cents,cash_payout_only)' in source)=0
    or position('values(shop,authid,saleid,''cash'',(c_cash+c_card)::bigint' in source)=0
    or position('if policy_version_value is null and c_card+reimb_card>0' in source)>0 then
    raise exception 'cash_only_refund_writer_patch_incomplete';
  end if;
  execute source;
  auth_new_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure),'sha256'),'hex');

  source:=pg_catalog.pg_get_functiondef('private.assert_refund_plan(uuid,uuid)'::regprocedure);
  source:=replace(source,'if parent.policy_version is not null then','if parent.policy_version is not null or parent.cash_payout_only then');
  if position('parent.policy_version is not null or parent.cash_payout_only' in source)=0 then
    raise exception 'cash_only_refund_plan_patch_incomplete';
  end if;
  execute source;
  plan_new_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.assert_refund_plan(uuid,uuid)'::regprocedure),'sha256'),'hex');

  capability_source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  capability_source:=replace(capability_source,auth_old_hash,auth_new_hash);
  capability_source:=replace(capability_source,plan_old_hash,plan_new_hash);
  if position(auth_new_hash in capability_source)=0 or position(plan_new_hash in capability_source)=0 then
    raise exception 'cash_only_refund_capability_repin_failed';
  end if;
  execute capability_source;
end
$cash_only_writer$;

select private.assert_sprint13_2b_capabilities();
commit;
