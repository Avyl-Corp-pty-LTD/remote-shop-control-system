begin;

alter table private.sale_refund_approval_requests add column shop_session_id uuid;
alter table private.sale_refund_approval_requests add constraint sale_refund_request_session_fk
  foreign key(shop_id,shop_session_id) references public.shop_sessions(shop_id,id) on delete restrict;

create function private.check_worker_refund_policy(
  p_shop_id uuid,p_actor uuid,p_session_id uuid,p_business_date date,p_sale_id uuid,
  p_reason text,p_payload jsonb,p_cash_amount numeric,p_original_card numeric
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare policy private.shop_refund_policies; authority private.shop_refund_worker_authority;
  approved private.sale_refund_approval_requests; request_id uuid; fingerprint text; sale_date date;
  used_worker numeric:=0; used_shop numeric:=0; reserved_sale integer:=0; cash_basis record;
  movement_net numeric:=0; reserved_cash numeric:=0; escalation text; requested_cash bigint;
begin
  if not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=p_actor
      and m.role='worker' and m.revoked_at is null)
    or not exists(select 1 from public.shop_sessions s where s.shop_id=p_shop_id and s.id=p_session_id
      and s.state='active' and s.business_date=p_business_date) then
    return jsonb_build_object('decision','reject','code','not_authorized');
  end if;
  fingerprint:=encode(extensions.digest(convert_to(p_payload::text,'UTF8'),'sha256'),'hex');
  select r.* into approved from private.sale_refund_approval_requests r
    where r.shop_id=p_shop_id and r.worker_user_id=p_actor and r.payload_fingerprint=fingerprint and r.state='approved'
    order by r.created_at desc limit 1 for update;
  if approved.id is null then
    select r.* into approved from private.sale_refund_approval_requests r
      where r.shop_id=p_shop_id and r.worker_user_id=p_actor and r.payload_fingerprint=fingerprint and r.state='pending'
      order by r.created_at desc limit 1 for update;
    if approved.id is not null then
      return jsonb_build_object('decision','pending','code','refund_approval_pending','requestId',approved.id,'policyVersion',approved.policy_version);
    end if;
  end if;
  if approved.id is not null then
    select p.* into policy from private.shop_refund_policies p where p.shop_id=p_shop_id and p.version_number=approved.policy_version;
  else
    select p.* into policy from private.shop_refund_policies p where p.shop_id=p_shop_id and p.effective_at<=clock_timestamp()
      order by p.version_number desc limit 1;
  end if;
  select a.* into authority from private.shop_refund_worker_authority a
    where a.shop_id=p_shop_id and a.worker_user_id=p_actor;
  if policy.shop_id is null or not coalesce(authority.enabled,false) then
    return jsonb_build_object('decision','reject','code','worker_refund_not_delegated');
  end if;
  if p_reason=any(policy.blocked_reasons) then return jsonb_build_object('decision','reject','code','refund_reason_blocked'); end if;
  if not p_reason=any(policy.allowed_reasons) and not p_reason=any(policy.owner_approval_reasons) then
    return jsonb_build_object('decision','reject','code','refund_reason_not_allowed'); end if;
  if p_original_card>0 and not policy.allow_card_funded_cash then
    return jsonb_build_object('decision','reject','code','card_cash_refund_not_permitted'); end if;
  if exists(select 1 from jsonb_array_elements(p_payload->'lines') x
    where not (x.value->>'returnDisposition'=any(policy.allowed_conditions))) then
    return jsonb_build_object('decision','reject','code','refund_return_condition_not_allowed'); end if;
  if policy.require_return and exists(select 1 from jsonb_array_elements(p_payload->'lines') x
    where x.value->>'returnDisposition' not in ('returned_sellable','returned_damaged','returned_expired')) then
    return jsonb_build_object('decision','reject','code','physical_return_required'); end if;
  select ss.business_date into sale_date from public.sales s join public.shop_sessions ss
    on ss.shop_id=s.shop_id and ss.id=s.shop_session_id where s.shop_id=p_shop_id and s.id=p_sale_id;
  if sale_date is null then return jsonb_build_object('decision','reject','code','sale_not_found'); end if;
  requested_cash:=p_cash_amount::bigint;
  perform 1 from public.shops s where s.id=p_shop_id for update;
  select coalesce(sum(a.policy_cash_amount_cents::numeric),0) into used_shop
    from private.sale_refund_authorizations a where a.shop_id=p_shop_id and a.policy_business_date=p_business_date
      and a.current_state<>'cancelled';
  select used_shop+coalesce(sum(r.requested_cash_cents::numeric),0) into used_shop
    from private.sale_refund_approval_requests r where r.shop_id=p_shop_id and r.business_date=p_business_date
      and r.state in ('pending','approved') and (approved.id is null or r.id<>approved.id);
  if used_shop+requested_cash>policy.shop_daily_cents then
    return jsonb_build_object('decision','reject','code','shop_daily_refund_limit_exceeded','policyVersion',policy.version_number);
  end if;
  select coalesce(sum(a.policy_cash_amount_cents::numeric),0) into used_worker
    from private.sale_refund_authorizations a where a.shop_id=p_shop_id and a.authorized_by=p_actor
      and a.policy_business_date=p_business_date and a.current_state<>'cancelled';
  select used_worker+coalesce(sum(r.requested_cash_cents::numeric),0) into used_worker
    from private.sale_refund_approval_requests r where r.shop_id=p_shop_id and r.worker_user_id=p_actor
      and r.business_date=p_business_date and r.state in ('pending','approved') and (approved.id is null or r.id<>approved.id);
  select count(*) into reserved_sale from private.sale_refund_authorizations a
    where a.shop_id=p_shop_id and a.sale_id=p_sale_id and a.current_state<>'cancelled';
  select reserved_sale+count(*) into reserved_sale from private.sale_refund_approval_requests r
    where r.shop_id=p_shop_id and r.sale_id=p_sale_id and r.state in ('pending','approved') and (approved.id is null or r.id<>approved.id);
  if reserved_sale>=policy.repeat_refund_threshold then escalation:='repeat_refund_threshold'; end if;
  if p_reason=any(policy.owner_approval_reasons) then escalation:='owner_approval_reason'; end if;
  if p_business_date-sale_date>policy.return_window_days then escalation:='outside_voluntary_return_window'; end if;
  if requested_cash>least(policy.worker_per_refund_cents,authority.per_refund_cents)
    or used_worker+requested_cash>least(policy.worker_daily_cents,authority.daily_cents) then
    escalation:=coalesce(escalation,'worker_delegated_limit_exceeded');
  end if;
  if approved.id is null and escalation is not null then
    select r.* into approved from private.sale_refund_approval_requests r where r.shop_id=p_shop_id
      and r.worker_user_id=p_actor and r.payload_fingerprint=fingerprint and r.state in ('pending','approved')
      order by r.created_at desc limit 1 for update;
    if approved.id is not null and approved.state='pending' then
      return jsonb_build_object('decision','pending','code','refund_approval_pending','requestId',approved.id,'policyVersion',approved.policy_version);
    end if;
    request_id:=gen_random_uuid();
    insert into private.sale_refund_approval_requests(shop_id,id,sale_id,worker_user_id,policy_version,business_date,
      shop_session_id,request_payload,payload_fingerprint,requested_cash_cents,escalation_code,state)
    values(p_shop_id,request_id,p_sale_id,p_actor,policy.version_number,p_business_date,p_session_id,p_payload,
      fingerprint,requested_cash,escalation,'pending');
    return jsonb_build_object('decision','pending','code','refund_approval_pending','requestId',request_id,'policyVersion',policy.version_number);
  end if;
  if approved.id is null and requested_cash>least(policy.worker_per_refund_cents,authority.per_refund_cents) then
    return jsonb_build_object('decision','reject','code','worker_refund_limit_exceeded','policyVersion',policy.version_number);
  end if;
  select * into cash_basis from private.cash_session_basis(p_shop_id,p_session_id);
  if cash_basis.basis_cents is null or cash_basis.basis_source in ('none','carried_uncounted') then
    return jsonb_build_object('decision','reject','code','cash_basis_unavailable','policyVersion',policy.version_number);
  end if;
  select coalesce(sum(m.delta_cents::numeric),0) into movement_net from public.cash_movements m
    where m.shop_id=p_shop_id and m.shop_session_id=p_session_id;
  select coalesce(sum(l.tender_reversal_cents::numeric+l.reimbursement_cents::numeric),0) into reserved_cash
    from private.sale_refund_authorizations a join private.sale_refund_authorization_legs l
      on l.shop_id=a.shop_id and l.authorization_id=a.id
    where a.shop_id=p_shop_id and a.authorization_session_id=p_session_id
      and a.current_state in ('authorized','executing','executed') and l.method='cash';
  select reserved_cash+coalesce(sum(r.requested_cash_cents::numeric),0) into reserved_cash
    from private.sale_refund_approval_requests r where r.shop_id=p_shop_id and r.shop_session_id=p_session_id
      and r.state in ('pending','approved') and (approved.id is null or r.id<>approved.id);
  if cash_basis.basis_cents::numeric+movement_net-reserved_cash<requested_cash then
    return jsonb_build_object('decision','reject','code','expected_till_cash_insufficient','policyVersion',policy.version_number);
  end if;
  if approved.id is not null then
    return jsonb_build_object('decision','authorize','code','refund_approved','policyVersion',approved.policy_version,'requestId',approved.id);
  end if;
  return jsonb_build_object('decision','authorize','code','refund_policy_authorized','policyVersion',policy.version_number);
end
$function$;
revoke all on function private.check_worker_refund_policy(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric) from public,anon,authenticated,service_role;
insert into private.refund_consumer_registry(consumer_signature,classification)
values ('private.check_worker_refund_policy(uuid,uuid,uuid,date,uuid,text,jsonb,numeric,numeric)','canonical_writer')
on conflict(consumer_signature) do update set classification=excluded.classification;

-- Extend the accepted authorization writer in place. All original source-line,
-- tender, credit, inventory and revision checks remain in that function.
do $worker_authorize$
declare source text; marker text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure);
  source:=replace(source,'session_row public.shop_sessions; created_at timestamptz:=clock_timestamp();',
    'session_row public.shop_sessions; created_at timestamptz:=clock_timestamp(); policy_check jsonb; policy_version_value integer;');
  source:=replace(source,'if op.actor_role<>''owner'' then return private.finish_operation(shop,opid,''rejected'',''not_authorized'',''{}''); end if;',
    'if op.actor_role not in (''owner'',''worker'') then return private.finish_operation(shop,opid,''rejected'',''not_authorized'',''{}''); end if;');
  source:=replace(source,'perform 1 from public.shops s where s.id=shop for share;',
    'perform 1 from public.shops s where s.id=shop for update;');
  marker:='  authid:=gen_random_uuid();';
  replacement:=$sql$
  if op.actor_role='worker' then
    if reimb_card<>0 then return private.finish_operation(shop,opid,'rejected','cash_only_refund_required','{}'); end if;
    policy_check:=private.check_worker_refund_policy(shop,actor,op.shop_session_id,session_row.business_date,saleid,
      reason,payload,c_cash+c_card+reimb_cash+reimb_card,c_card);
    if policy_check->>'decision'='reject' then
      return private.finish_operation(shop,opid,'rejected',coalesce(policy_check->>'code','refund_policy_denied'),'{}');
    elsif policy_check->>'decision'='pending' then
      return private.finish_operation(shop,opid,'accepted','refund_approval_pending',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','refund_approval_request','id',policy_check->>'requestId'))));
    end if;
    policy_version_value:=(policy_check->>'policyVersion')::integer;
  end if;
$sql$||marker;
  if position(marker in source)=0 then raise exception 'worker_refund_authorize_anchor_missing'; end if;
  source:=replace(source,marker,replacement);
  source:=replace(source,'reimb_cash_cents,reimb_card_cents,stock_effect_ack,reason_code,authorized_at,expires_at,creation_xid,current_state,state_seq)',
    'reimb_cash_cents,reimb_card_cents,stock_effect_ack,reason_code,authorized_at,expires_at,creation_xid,current_state,state_seq,policy_version,policy_business_date,policy_cash_amount_cents)');
  source:=replace(source,'values(shop,authid,saleid,opid,op.shop_session_id,actor,''owner'',revision,refund_value::bigint,c_cash::bigint,c_card::bigint,c_credit::bigint,',
    'values(shop,authid,saleid,opid,op.shop_session_id,actor,op.actor_role,revision,refund_value::bigint,c_cash::bigint,c_card::bigint,c_credit::bigint,');
  source:=replace(source,'values(shop,authid,saleid,opid,op.shop_session_id,actor,''owner'',revision,refund_value::bigint,c_cash::bigint,c_card::bigint,c_credit::bigint,',
    'values(shop,authid,saleid,opid,op.shop_session_id,actor,op.actor_role,revision,refund_value::bigint,c_cash::bigint,c_card::bigint,c_credit::bigint,');
  source:=replace(source,'reimb_cash::bigint,reimb_card::bigint,ack,reason,created_at,created_at+interval ''24 hours'',creation,''authorized'',0);',
    'reimb_cash::bigint,reimb_card::bigint,ack,reason,created_at,created_at+interval ''24 hours'',creation,''authorized'',0,policy_version_value,case when policy_version_value is null then null else session_row.business_date end,case when policy_version_value is null then null else (c_cash+c_card+reimb_cash+reimb_card)::bigint end); if policy_check->>''code''=''refund_approved'' then update private.sale_refund_approval_requests set state=''used'' where shop_id=shop and id=(policy_check->>''requestId'')::uuid and worker_user_id=actor and state=''approved''; if not found then return private.finish_operation(shop,opid,''rejected'',''refund_approval_no_longer_valid'',''{}''); end if; end if;');
  source:=replace(source,'values(shop,authid,saleid,''cash'',c_cash::bigint,reimb_cash::bigint,creation); end if;',
    'values(shop,authid,saleid,''cash'',case when policy_version_value is null then c_cash::bigint else (c_cash+c_card)::bigint end,reimb_cash::bigint,creation); end if;');
  source:=replace(source,'if c_card+reimb_card>0 then insert into private.sale_refund_authorization_legs',
    'if policy_version_value is null and c_card+reimb_card>0 then insert into private.sale_refund_authorization_legs');
  if position('policy_check:=private.check_worker_refund_policy' in source)=0
    or position('policy_version,policy_business_date,policy_cash_amount_cents' in source)=0
    or position('actor,op.actor_role,revision' in source)=0 then
    raise exception 'worker_refund_authorize_patch_incomplete'; end if;
  execute source;
end
$worker_authorize$;

do $worker_guards$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('private.guard_refund_authorization_insert()'::regprocedure);
  source:=replace(source,'or op.actor_user_id is distinct from auth.uid() or op.actor_role<>''owner''',
    'or op.actor_user_id is distinct from auth.uid() or op.actor_role not in (''owner'',''worker'')');
  source:=replace(source,'or op.actor_user_id is distinct from new.authorized_by or op.actor_role is distinct from new.authorized_role',
    E'or op.actor_user_id is distinct from new.authorized_by or op.actor_role is distinct from new.authorized_role\n    or (op.actor_role=''worker'' and (new.policy_version is null or not exists(select 1 from private.shop_refund_worker_authority a join public.shop_memberships m on m.shop_id=a.shop_id and m.user_id=a.worker_user_id where a.shop_id=new.shop_id and a.worker_user_id=new.authorized_by and a.enabled and m.role=''worker'' and m.revoked_at is null)))');
  if position('op.actor_role not in (''owner'',''worker'')' in source)=0 or position('new.policy_version is null' in source)=0 then
    raise exception 'worker_refund_insert_guard_patch_incomplete'; end if;
  execute source;
  source:=pg_catalog.pg_get_functiondef('private.guard_refund_transition_insert()'::regprocedure);
  source:=replace(source,'(new.from_state=''none'' and (op.operation_type<>''sale.refund.authorize'' or op.actor_role<>''owner''))',
    '(new.from_state=''none'' and (op.operation_type<>''sale.refund.authorize'' or (op.actor_role<>''owner'' and not (op.actor_role=''worker'' and parent.policy_version is not null))))');
  source:=replace(source,'and op.operation_type=''sale.refund.authorize'' and op.actor_role=''owner''',
    'and op.operation_type=''sale.refund.authorize'' and (op.actor_role=''owner'' or (op.actor_role=''worker'' and parent.policy_version is not null))');
  if position('parent.policy_version is not null' in source)=0 then raise exception 'worker_refund_transition_guard_patch_incomplete'; end if;
  execute source;
end
$worker_guards$;

-- Canonical attempt start requires an active authorizer. Delegated Worker
-- authorizations are valid only while that same Worker remains an active
-- member of this shop; legacy Owner authorizations retain their old rule.
do $worker_attempt$
declare source text; old_pin text; new_pin text; capabilities text;
begin
  source:=pg_catalog.pg_get_functiondef('public.sale_refund_attempt_start(jsonb)'::regprocedure);
  source:=replace(source,
    'select exists(select 1 from public.shop_memberships m where m.shop_id=shop and m.user_id=parent.authorized_by and m.role=''owner'' and m.revoked_at is null for share) into authorizer_active;',
    'select exists(select 1 from public.shop_memberships m where m.shop_id=shop and m.user_id=parent.authorized_by and m.revoked_at is null and (m.role=''owner'' or (parent.authorized_role=''worker'' and parent.policy_version is not null and m.role=''worker'')) for share) into authorizer_active;');
  if position('parent.policy_version is not null and m.role=''worker''' in source)=0 then
    raise exception 'worker_refund_attempt_authority_patch_incomplete'; end if;
  execute source;
  new_pin:=encode(extensions.digest(pg_catalog.pg_get_functiondef('public.sale_refund_attempt_start(jsonb)'::regprocedure),'sha256'),'hex');
  old_pin:='3d696d1225cb8be3350d4a5eedc12971082c01b25ad4bc2cd05b297a1794c65f';
  capabilities:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  if position(old_pin in capabilities)=0 then raise exception 'worker_refund_attempt_capability_pin_missing'; end if;
  capabilities:=replace(capabilities,old_pin,new_pin);
  execute capabilities;
end
$worker_attempt$;

-- Keep policy cash legs while preserving separate original cash/card reversals.
do $refund_plan_assertion$
declare source text; start_marker text; end_marker text; original_block text; new_block text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_refund_plan(uuid,uuid)'::regprocedure);
  start_marker:='  select count(*) into expected_count from (values';
  end_marker:='  if (parent.credit_reversal_cents>0)';
  original_block:=substring(source from position(start_marker in source) for position(end_marker in source)-position(start_marker in source));
  if original_block is null or position(start_marker in source)=0 then raise exception 'refund_plan_leg_anchor_missing'; end if;
  new_block:=$sql$
  if parent.policy_version is not null then
    if parent.reimb_card_cents<>0 or leg_count<>(case when parent.policy_cash_amount_cents>0 then 1 else 0 end)
      or exists(select 1 from private.sale_refund_authorization_legs l where l.shop_id=target_shop and l.authorization_id=target_authorization
        and (l.method<>'cash' or l.tender_reversal_cents::numeric<>parent.cash_reversal_cents::numeric+parent.card_reversal_cents::numeric
          or l.reimbursement_cents::numeric<>parent.reimb_cash_cents::numeric)) then
      raise exception 'refund_plan_cash_policy_leg_mismatch' using errcode='23514'; end if;
  else
$sql$||original_block||$sql$
  end if;
$sql$;
  source:=replace(source,original_block,new_block);
  execute source;
end
$refund_plan_assertion$;

-- Extend immutable-writer capability pins after the accepted functions have
-- been patched. Later integrity checks continue to detect drift.
do $repin$
declare source text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2b_capabilities()'::regprocedure);
  source:=replace(source,'a1482670214d4cef06560b288f389a425f8a3d15371736d834959b82b01212ca','55616601fd9051da7d982fe01eafb56e49937c3ba537f8358677175653648e3a');
  source:=replace(source,'727fc8f89ea80106004ad236bed00fc8a6fe02a31aa9773b634aacef64278f05','d478f6e3248faefb05b695f3e9c1fdca313469c1e7dc4da895eea2d7d8d08951');
  source:=replace(source,'4954b541e969567d5ba460c9d2973b02ea0a3164b625430656a5d4f3a2f610b6','38d012e35a1f8bdd498de969aa860e9023277b208a4cb8adefb65625f017ff35');
  execute source;
end
$repin$;

revoke all on function private.assert_sprint13_2b_capabilities() from public,anon,authenticated,service_role;
select private.assert_sprint13_2b_capabilities();

commit;
