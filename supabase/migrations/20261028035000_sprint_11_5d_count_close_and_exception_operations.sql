begin;

-- M-D completion: the activation preflight remains false until every runtime
-- capability and the close integrity assertions in this migration exist.
create or replace function private.assert_closing_regime_capabilities()
returns void language plpgsql security definer set search_path = '' as $function$
begin
  perform private.assert_exact_attempt_bindings();
  perform private.assert_required_check_semantics();
  if to_regprocedure('public.get_cash_count_context(uuid,uuid)') is null
    or to_regprocedure('public.get_cash_visibility_state(uuid,uuid)') is null
    or to_regprocedure('public.get_cash_count_result(uuid,uuid)') is null
    or to_regprocedure('public.get_cash_count_submit_status(uuid,uuid)') is null
    or to_regprocedure('public.get_session_close_result(uuid,uuid)') is null
    or to_regprocedure('public.get_session_close_prerequisites(uuid,uuid)') is null
    or to_regprocedure('public.close_shop_session_v2(uuid,integer,uuid,jsonb)') is null
    or to_regprocedure('public.close_shop_session_with_exception(uuid,integer,uuid,text,text,text[])') is null then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='close_evidence_runtime_incomplete';
  end if;
  if not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='cash_movements_zz_custody_open' and t.tgenabled<>'D' and t.tgrelid='public.cash_movements'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='expenses_zz_custody_open' and t.tgenabled<>'D' and t.tgrelid='public.expenses'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='deposits_zz_custody_open' and t.tgenabled<>'D' and t.tgrelid='public.bank_deposits'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='cash_counts_guard' and t.tgenabled<>'D' and t.tgrelid='public.cash_counts'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='cash_counts_no_truncate' and t.tgenabled<>'D' and t.tgrelid='public.cash_counts'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='stock_count_lines_immutable' and t.tgenabled<>'D' and t.tgrelid='public.stock_count_lines'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='shop_session_history_guard' and t.tgenabled<>'D' and t.tgrelid='public.shop_session_state_history'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='stock_activation_choke' and t.tgenabled<>'D' and t.tgrelid='public.stock_count_regime_activations'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='closing_activation_choke' and t.tgenabled<>'D' and t.tgrelid='public.closing_regime_activations'::regclass) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='close_evidence_integrity_incomplete';
  end if;
  if not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='close_integrity_from_close' and t.tgenabled<>'D' and t.tgrelid='public.shop_session_closes'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='close_integrity_from_exception' and t.tgenabled<>'D' and t.tgrelid='public.shop_session_close_exceptions'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='close_integrity_from_item' and t.tgenabled<>'D' and t.tgrelid='public.shop_session_close_exception_items'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='shop_session_closes_guard' and t.tgenabled<>'D' and t.tgrelid='public.shop_session_closes'::regclass)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgname='shop_session_closes_no_truncate' and t.tgenabled<>'D' and t.tgrelid='public.shop_session_closes'::regclass) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='close_evidence_integrity_incomplete';
  end if;
end;
$function$;

create function public.get_cash_count_context(p_shop_id uuid,p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid := (select auth.uid()); member public.shop_memberships; s public.shop_sessions; h public.shop_session_state_history; ctx public.closing_attempt_contexts;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.* into member from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  if not found or member.role<>'worker' then raise exception 'not_authorized' using errcode='42501'; end if;
  select x.* into s from public.shop_sessions x where x.shop_id=p_shop_id and x.id=p_session_id;
  if not found or s.state<>'closing' or not exists(select 1 from public.closing_regime_activations a where a.shop_id=p_shop_id) then
    raise exception 'session_not_closing' using errcode='P0001';
  end if;
  select x.* into h from public.shop_session_state_history x where x.shop_id=p_shop_id and x.session_id=p_session_id and x.to_state='closing' order by x.seq desc limit 1;
  if private.attempt_regime_grandfathered(p_shop_id,p_session_id,h.seq) then raise exception 'count_client_required' using errcode='P0001'; end if;
  select x.* into ctx from public.closing_attempt_contexts x where x.shop_id=p_shop_id and x.session_id=p_session_id and x.closing_attempt_seq=h.seq;
  if not found then raise exception 'blind_context_invalid' using errcode='P0001'; end if;
  if exists(select 1 from public.cash_counts c where c.shop_id=p_shop_id and c.shop_session_id=p_session_id and c.closing_attempt_seq=h.seq and c.count_regime=2) then
    raise exception 'count_already_submitted' using errcode='P0001';
  end if;
  return jsonb_build_object('sessionId',p_session_id,'closingAttemptSeq',h.seq,'visibilityGeneration',ctx.visibility_generation,'contextId',ctx.context_id);
end;
$function$;

create function public.get_cash_visibility_state(p_shop_id uuid,p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
begin
  return private.cash_visibility_state(p_shop_id,p_session_id);
end;
$function$;

create function private.cash_local_attestation_valid(p jsonb)
returns boolean language plpgsql immutable set search_path = '' as $function$
declare k text; v text;
begin
  if jsonb_typeof(p)<>'object' or (select count(*) from jsonb_object_keys(p))<>6 then return false; end if;
  foreach k in array array['queued','leased','awaitingDependencies','needsAttention','rejected','localRecovery'] loop
    if not (p ? k) or jsonb_typeof(p->k)<>'number' then return false; end if;
    v:=p->>k;
    if v !~ '^(0|[1-9][0-9]{0,4})$' or v::integer>10000 then return false; end if;
  end loop;
  return true;
end;
$function$;
revoke all on function private.cash_local_attestation_valid(jsonb) from public,anon,authenticated,service_role;

create or replace function public.cash_count(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare started jsonb; env jsonb; p jsonb; op public.operations; shop uuid; oid uuid; actor uuid; sid uuid;
  count_id uuid; counted bigint; s public.shop_sessions; attempt integer; basis record; movement_net numeric;
  watermark bigint; expected numeric; variance numeric; policy public.cash_policies; retained numeric; deposit_expected numeric;
  context_row public.closing_attempt_contexts; supplied_context jsonb; membership public.shop_memberships; is_regime boolean;
  local_attestation jsonb; conflict_name text;
begin
  started:=private.begin_operation(p_envelope,'cash.count');
  if started->>'kind'<>'execute' then return started; end if;
  env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; oid:=(started->>'operationId')::uuid; actor:=auth.uid(); sid:=(env->>'session_id')::uuid; p:=env->'payload';
  select * into op from public.operations o where o.shop_id=shop and o.operation_id=oid;
  if actor is null or op.actor_user_id is distinct from actor then return private.finish_operation(shop,oid,'rejected','not_authorized','{}'::jsonb); end if;
  is_regime:=exists(select 1 from public.closing_regime_activations a where a.shop_id=shop);
  if not is_regime then
    if op.payload_version<>1 or op.actor_role not in ('owner'::public.shop_role,'worker'::public.shop_role) or not private.cash_payload_valid(p,'cash.count') then
      return private.finish_operation(shop,oid,'rejected','invalid_payload','{}'::jsonb);
    end if;
    count_id:=(p->>'countId')::uuid; counted:=(p->>'countedCents')::bigint;
    return private.cash_count_legacy_execute(p_envelope,started,env,op,shop,oid,actor,sid,count_id,counted);
  end if;
  if jsonb_typeof(p)<>'object' or (select count(*) from jsonb_object_keys(p))<>4 or not(p?'countId' and p?'countedCents' and p?'blindContext' and p?'localPhysicalOperationAttestation')
    or (p-'countId'-'countedCents'-'blindContext'-'localPhysicalOperationAttestation')<>'{}'::jsonb
    or not private.cash_local_attestation_valid(p->'localPhysicalOperationAttestation') or jsonb_typeof(p->'blindContext')<>'object'
    or (select count(*) from jsonb_object_keys(p->'blindContext'))<>4
    or not((p->'blindContext')?'sessionId' and (p->'blindContext')?'closingAttemptSeq' and (p->'blindContext')?'visibilityGeneration' and (p->'blindContext')?'contextId')
    or coalesce(p->>'countId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or jsonb_typeof(p->'countedCents')<>'string' or (p->>'countedCents') !~ '^(0|[1-9][0-9]{0,18})$'
    or (p->>'countedCents')::numeric>9223372036854775807
    or coalesce(p->'blindContext'->>'sessionId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or coalesce(p->'blindContext'->>'contextId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or coalesce(p->'blindContext'->>'closingAttemptSeq','') !~ '^[1-9][0-9]*$'
    or coalesce(p->'blindContext'->>'visibilityGeneration','') !~ '^[1-9][0-9]*$' then
    return private.finish_operation(shop,oid,'rejected','invalid_payload','{}'::jsonb);
  end if;
  if op.payload_version<>2 or op.actor_role<>'worker'::public.shop_role then
    return private.finish_operation(shop,oid,'rejected',case when op.actor_role<>'worker'::public.shop_role then 'not_authorized' else 'count_client_required' end,'{}'::jsonb);
  end if;
  count_id:=(p->>'countId')::uuid; counted:=private.parse_cash_cents(p->>'countedCents'); supplied_context:=p->'blindContext';
  local_attestation:=p->'localPhysicalOperationAttestation';
  select m.* into membership from public.shop_memberships m where m.shop_id=shop and m.user_id=actor and m.revoked_at is null and m.role='worker';
  if not found then return private.finish_operation(shop,oid,'rejected','not_authorized','{}'::jsonb); end if;
  select x.* into s from public.shop_sessions x where x.shop_id=shop and x.id=sid for update;
  if not found or s.state<>'closing' then return private.finish_operation(shop,oid,'needs_attention','session_not_closing','{}'::jsonb); end if;
  select h.seq into attempt from public.shop_session_state_history h where h.shop_id=shop and h.session_id=sid and h.to_state='closing' order by h.seq desc limit 1;
  if private.attempt_regime_grandfathered(shop,sid,attempt) then return private.finish_operation(shop,oid,'rejected','count_client_required','{}'::jsonb); end if;
  select c.* into context_row from public.closing_attempt_contexts c where c.shop_id=shop and c.session_id=sid and c.closing_attempt_seq=attempt;
  if not found or (supplied_context->>'sessionId')::uuid<>sid or (supplied_context->>'closingAttemptSeq')::integer<>attempt
    or (supplied_context->>'visibilityGeneration')::bigint<>context_row.visibility_generation or (supplied_context->>'contextId')::uuid<>context_row.context_id then
    return private.finish_operation(shop,oid,'rejected','blind_context_invalid','{}'::jsonb);
  end if;
  if exists(select 1 from public.cash_counts c where c.shop_id=shop and c.shop_session_id=sid and c.closing_attempt_seq=attempt) then
    return private.finish_operation(shop,oid,'rejected','count_already_submitted','{}'::jsonb);
  end if;
  if exists(select 1 from public.operations o where o.shop_id=shop and o.shop_session_id=sid
    and o.operation_type in ('sale.create','expense.record','bank_deposit.record','credit.repayment.record','purchase.record_emergency')
    and o.state in ('claimed','awaiting_dependencies')) then
    return private.finish_operation(shop,oid,'needs_attention','cash_operations_pending','{}'::jsonb);
  end if;
  select * into basis from private.cash_session_basis(shop,sid);
  select coalesce(sum(m.delta_cents::numeric),0),coalesce(max(m.ledger_seq),0) into movement_net,watermark
    from public.cash_movements m where m.shop_id=shop and m.shop_session_id=sid;
  if movement_net not between -9223372036854775808::numeric and 9223372036854775807::numeric then
    return private.finish_operation(shop,oid,'rejected','amount_out_of_range','{}'::jsonb);
  end if;
  if basis.basis_cents is not null then
    expected:=basis.basis_cents::numeric+movement_net;
    variance:=counted::numeric-expected;
    if expected not between -9223372036854775808::numeric and 9223372036854775807::numeric or variance not between -9223372036854775808::numeric and 9223372036854775807::numeric then
      return private.finish_operation(shop,oid,'rejected','amount_out_of_range','{}'::jsonb);
    end if;
  else expected:=null; variance:=null; end if;
  select cp.* into policy from public.cash_policies cp where cp.shop_id=shop order by cp.version_number desc limit 1;
  if found then retained:=least(counted::numeric,policy.petty_cash_target_cents::numeric); deposit_expected:=greatest(counted::numeric-policy.petty_cash_target_cents::numeric,0);
  else retained:=null; deposit_expected:=null; end if;
  begin
    insert into public.cash_counts(id,shop_id,operation_id,shop_session_id,actor_user_id,closing_attempt_seq,
      basis_cents,basis_source,movement_watermark,movement_net_cents,expected_cents,counted_cents,variance_cents,
      count_regime,blind_context_id,visibility_generation,actor_role,membership_id,policy_id,petty_cash_target_cents,
      retained_expected_cents,expected_deposit_cents,known_unresolved_cash_op_count,local_unresolved_physical_count,
      device_attested_queued_count,device_attested_leased_count,device_attested_awaiting_dependencies_count,
      device_attested_needs_attention_count,device_attested_rejected_count,device_attested_local_recovery_count)
    values(count_id,shop,oid,sid,actor,attempt,basis.basis_cents,basis.basis_source,watermark,movement_net::bigint,
      expected::bigint,counted,variance::bigint,2,context_row.context_id,context_row.visibility_generation,'worker',membership.id,
      policy.id,policy.petty_cash_target_cents,retained::bigint,deposit_expected::bigint,
      (select count(*)::integer from public.operations o where o.shop_id=shop and o.shop_session_id=sid
        and o.operation_type in ('sale.create','expense.record','bank_deposit.record','credit.repayment.record','purchase.record_emergency')
        and o.state in ('needs_attention','rejected')),
      ((local_attestation->>'needsAttention')::integer+(local_attestation->>'rejected')::integer+(local_attestation->>'localRecovery')::integer),
      (local_attestation->>'queued')::integer,(local_attestation->>'leased')::integer,
      (local_attestation->>'awaitingDependencies')::integer,(local_attestation->>'needsAttention')::integer,
      (local_attestation->>'rejected')::integer,(local_attestation->>'localRecovery')::integer);
  exception when unique_violation then
    get stacked diagnostics conflict_name=constraint_name;
    if conflict_name='cash_counts_pkey' then
      return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb);
    elsif conflict_name in ('cash_counts_one_successor_uidx','cash_counts_one_root_uidx','cash_counts_attempt_parent_unique') then
      return private.finish_operation(shop,oid,'rejected','count_already_submitted','{}'::jsonb);
    else
      raise;
    end if;
  end;
  return private.finish_operation(shop,oid,'accepted','cash_counted',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','cash_count','id',count_id))));
end;
$function$;

-- A compatibility helper preserves the old v1 chain for dormant shops and the
-- one exact attempt captured by activation. The caller supplies already parsed,
-- authenticated kernel rows; all other attempts are forced through v2.
create function private.cash_count_legacy_execute(p_envelope jsonb,started jsonb,env jsonb,op public.operations,shop uuid,oid uuid,actor uuid,sid uuid,count_id uuid,counted bigint)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare p jsonb:=env->'payload'; s public.shop_sessions; attempt integer; supersedes uuid; tip public.cash_counts;
  basis record; movement_net numeric; watermark bigint; expected numeric; variance numeric; conflict_name text;
begin
  if not private.cash_payload_valid(p,'cash.count') then return private.finish_operation(shop,oid,'rejected','invalid_payload','{}'::jsonb); end if;
  if exists(select 1 from public.closing_regime_activations a where a.shop_id=shop) then
    select h.seq into attempt from public.shop_session_state_history h where h.shop_id=shop and h.session_id=sid and h.to_state='closing' order by h.seq desc limit 1;
    if not private.attempt_regime_grandfathered(shop,sid,attempt) then return private.finish_operation(shop,oid,'rejected','count_client_required','{}'::jsonb); end if;
  end if;
  supersedes:=nullif(p->>'supersedesCountId','')::uuid;
  select * into s from public.shop_sessions x where x.id=sid and x.shop_id=shop for update;
  if not found or s.state<>'closing' then return private.finish_operation(shop,oid,'needs_attention','session_not_closing','{}'::jsonb); end if;
  select h.seq into attempt from public.shop_session_state_history h where h.session_id=sid and h.shop_id=shop and h.to_state='closing' order by h.seq desc limit 1;
  if exists(select 1 from public.cash_counts c where c.id=count_id) then
    return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb);
  end if;
  select c.* into tip from public.cash_counts c where c.shop_id=shop and c.shop_session_id=sid and c.closing_attempt_seq=attempt and not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id);
  if (tip.id is null and supersedes is not null) or (tip.id is not null and supersedes is null) or (tip.id is not null and supersedes is distinct from tip.id) then return private.finish_operation(shop,oid,'rejected','count_supersession_invalid','{}'::jsonb); end if;
  select * into basis from private.cash_session_basis(shop,sid);
  if basis.basis_cents is null then return private.finish_operation(shop,oid,'needs_attention','cash_basis_missing','{}'::jsonb); end if;
  select coalesce(sum(m.delta_cents::numeric),0),coalesce(max(m.ledger_seq),0) into movement_net,watermark from public.cash_movements m where m.shop_id=shop and m.shop_session_id=sid;
  expected:=basis.basis_cents::numeric+movement_net; variance:=counted::numeric-expected;
  insert into public.cash_counts(id,shop_id,operation_id,shop_session_id,actor_user_id,closing_attempt_seq,basis_cents,basis_source,movement_watermark,movement_net_cents,expected_cents,counted_cents,variance_cents,supersedes_count_id,count_regime)
  values(count_id,shop,oid,sid,actor,attempt,basis.basis_cents,basis.basis_source,watermark,movement_net::bigint,expected::bigint,counted,variance::bigint,supersedes,1);
  return private.finish_operation(shop,oid,'accepted','cash_counted',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','cash_count','id',count_id))));
exception when unique_violation then get stacked diagnostics conflict_name=constraint_name;
  if conflict_name='cash_counts_pkey' then return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb);
  elsif conflict_name in ('cash_counts_one_successor_uidx','cash_counts_one_root_uidx','cash_counts_attempt_parent_unique') then
    return private.finish_operation(shop,oid,'rejected','count_already_submitted','{}'::jsonb);
  else
    raise;
  end if;
end;
$function$;

create function public.get_cash_count_submit_status(p_shop_id uuid,p_operation_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); op public.operations; count_id uuid;
begin
  if actor is null or not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='worker' and m.revoked_at is null) then raise exception 'not_authorized' using errcode='42501'; end if;
  select o.* into op from public.operations o where o.shop_id=p_shop_id and o.operation_id=p_operation_id and o.actor_user_id=actor and o.operation_type='cash.count';
  if not found then return jsonb_build_object('state','unknown'); end if;
  select c.id into count_id from public.cash_counts c where c.shop_id=p_shop_id and c.operation_id=p_operation_id;
  if op.state in ('claimed','awaiting_dependencies') then return jsonb_build_object('state','pending'); end if;
  return jsonb_build_object('state',op.state,'code',op.result_code,'countId',count_id);
end;
$function$;

create function public.get_cash_count_result(p_shop_id uuid,p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); member public.shop_memberships; s public.shop_sessions; attempt integer; c public.cash_counts; vis jsonb;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.* into member from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select x.* into s from public.shop_sessions x where x.shop_id=p_shop_id and x.id=p_session_id;
  if not found then return jsonb_build_object('visibility','blind'); end if;
  select h.seq into attempt from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=p_session_id and h.to_state='closing' order by h.seq desc limit 1;
  if attempt is null or private.closing_attempt_status(p_shop_id,p_session_id,attempt)='aborted' then return jsonb_build_object('visibility','blind'); end if;
  select x.* into c from public.cash_counts x where x.shop_id=p_shop_id and x.shop_session_id=p_session_id and x.closing_attempt_seq=attempt
    and (x.count_regime=2 or private.attempt_regime_grandfathered(p_shop_id,p_session_id,attempt)) order by x.recorded_at desc limit 1;
  if not found then return jsonb_build_object('visibility','blind'); end if;
  if member.role='worker' and c.actor_user_id<>actor then return jsonb_build_object('visibility','blind'); end if;
  vis:=private.cash_visibility_state(p_shop_id,p_session_id);
  if s.state='closing' and (vis->>'state'<>'CASH_REVEALED_POST_COUNT' or (vis->>'closingAttemptSeq')::integer<>attempt) then return jsonb_build_object('visibility','blind'); end if;
  return jsonb_build_object('visibility','revealed_post_count','sessionId',p_session_id,'closingAttemptSeq',attempt,
    'countId',c.id,'expectedCents',c.expected_cents::text,'countedCents',c.counted_cents::text,'varianceCents',c.variance_cents::text,
    'retainedTargetCents',c.petty_cash_target_cents::text,'retainedCents',c.retained_expected_cents::text,
    'expectedDepositCents',c.expected_deposit_cents::text,'basisClass',case when c.basis_source='carried_uncounted' then 'not_verified' when c.basis_source='none' then 'none' else 'counted' end,
    'knownUnresolvedCashOpCount',c.known_unresolved_cash_op_count,'localUnresolvedPhysicalCount',c.local_unresolved_physical_count,
    'closeStatus',case when s.state='closed' then 'closed' else 'closing' end);
end;
$function$;

create function private.assert_close_integrity(target_shop uuid,target_session uuid,target_attempt integer)
returns void language plpgsql security definer set search_path = '' as $function$
declare c public.shop_session_closes; ex public.shop_session_close_exceptions; cash_state text; cash_id uuid; stock_state text; stock_id uuid; expected_items text[]; actual_items text[];
begin
  select x.* into c from public.shop_session_closes x where x.shop_id=target_shop and x.session_id=target_session and x.closing_attempt_seq=target_attempt;
  if not found then return; end if;
  select p.cash_status,p.cash_count_id,p.stock_status,p.stock_count_id into cash_state,cash_id,stock_state,stock_id
    from private.close_derived_prerequisites(target_shop,target_session,target_attempt) p;
  if c.cash_status is distinct from (case when cash_state='satisfied' then 'satisfied' else 'missing_excepted' end)
    or c.cash_count_id is distinct from cash_id
    or c.stock_status is distinct from (case when stock_state in ('satisfied','grandfathered_exempt') then stock_state else 'missing_excepted' end)
    or c.stock_count_id is distinct from stock_id then raise exception 'close_evidence_status_mismatch' using errcode='23514'; end if;
  select x.* into ex from public.shop_session_close_exceptions x where x.shop_id=target_shop and x.close_id=c.close_id;
  select coalesce(array_agg(code order by code),'{}'::text[]) into expected_items from (
    select 'cash_count_missing'::text code where cash_state='missing'
    union all select 'stock_count_missing'::text where stock_state='missing'
  ) items;
  select coalesce(array_agg(i.item_code order by i.item_code),'{}'::text[]) into actual_items
    from public.shop_session_close_exception_items i where i.shop_id=target_shop and i.close_id=c.close_id;
  if c.mode='normal' then
    if ex.close_id is not null or cardinality(expected_items)>0 or cardinality(actual_items)>0 then raise exception 'close_exception_shape_invalid' using errcode='23514'; end if;
  else
    if ex.close_id is null or cardinality(expected_items)=0 or actual_items is distinct from expected_items then raise exception 'close_exception_items_mismatch' using errcode='23514'; end if;
  end if;
end;
$function$;

create function private.check_close_integrity_trigger()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare target_shop uuid; target_session uuid; target_attempt integer;
begin
  if tg_table_name='shop_session_closes' then target_shop:=coalesce(new.shop_id,old.shop_id); target_session:=coalesce(new.session_id,old.session_id); target_attempt:=coalesce(new.closing_attempt_seq,old.closing_attempt_seq);
  elsif tg_table_name='cash_counts' then target_shop:=coalesce(new.shop_id,old.shop_id); target_session:=coalesce(new.shop_session_id,old.shop_session_id); target_attempt:=coalesce(new.closing_attempt_seq,old.closing_attempt_seq);
  elsif tg_table_name='stock_counts' then target_shop:=coalesce(new.shop_id,old.shop_id); target_session:=coalesce(new.shop_session_id,old.shop_session_id); target_attempt:=coalesce(new.closing_attempt_seq,old.closing_attempt_seq);
  elsif tg_table_name='shop_session_close_exceptions' or tg_table_name='shop_session_close_exception_items' then
    select c.shop_id,c.session_id,c.closing_attempt_seq into target_shop,target_session,target_attempt from public.shop_session_closes c where c.shop_id=coalesce(new.shop_id,old.shop_id) and c.close_id=coalesce(new.close_id,old.close_id);
  else
    select c.shop_id,c.session_id,c.closing_attempt_seq into target_shop,target_session,target_attempt from public.shop_session_closes c join public.stock_counts sc on sc.shop_id=c.shop_id and sc.id=c.stock_count_id where sc.shop_id=coalesce(new.shop_id,old.shop_id) and sc.id=coalesce(new.count_id,old.count_id) limit 1;
  end if;
  if target_shop is not null then perform private.assert_close_integrity(target_shop,target_session,target_attempt); end if;
  return null;
end;
$function$;

create constraint trigger close_integrity_from_close after insert or update or delete on public.shop_session_closes deferrable initially deferred for each row execute function private.check_close_integrity_trigger();
create constraint trigger close_integrity_from_exception after insert or update or delete on public.shop_session_close_exceptions deferrable initially deferred for each row execute function private.check_close_integrity_trigger();
create constraint trigger close_integrity_from_item after insert or update or delete on public.shop_session_close_exception_items deferrable initially deferred for each row execute function private.check_close_integrity_trigger();
create constraint trigger close_integrity_from_cash_count after insert or update or delete on public.cash_counts deferrable initially deferred for each row execute function private.check_close_integrity_trigger();
create constraint trigger close_integrity_from_stock_count after insert or update or delete on public.stock_counts deferrable initially deferred for each row execute function private.check_close_integrity_trigger();

create function private.guard_close_evidence()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_op<>'INSERT' or current_setting('avyl.close_write',true) is distinct from 'trusted' then raise exception 'close evidence is immutable and RPC controlled' using errcode='42501'; end if;
  return new;
end;
$function$;
create trigger shop_session_closes_guard before insert or update or delete on public.shop_session_closes for each row execute function private.guard_close_evidence();
create trigger shop_session_close_exceptions_guard before insert or update or delete on public.shop_session_close_exceptions for each row execute function private.guard_close_evidence();
create trigger shop_session_close_exception_items_guard before insert or update or delete on public.shop_session_close_exception_items for each row execute function private.guard_close_evidence();
create trigger shop_session_closes_no_truncate before truncate on public.shop_session_closes for each statement execute function private.reject_session_truncate();
create trigger shop_session_close_exceptions_no_truncate before truncate on public.shop_session_close_exceptions for each statement execute function private.reject_session_truncate();
create trigger shop_session_close_items_no_truncate before truncate on public.shop_session_close_exception_items for each statement execute function private.reject_session_truncate();

create function public.close_shop_session_v2(p_session_id uuid,p_closing_attempt_seq integer,p_close_id uuid,p_blind_contract jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); actor_role public.shop_role; shop uuid; s public.shop_sessions; attempt integer;
  derived record; request_hash bytea; prior public.shop_session_closes; blockers text[]; closed_row public.shop_sessions; closed_seq integer;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select x.shop_id into shop from public.shop_sessions x where x.id=p_session_id;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  perform 1 from public.shops sh where sh.id=shop for no key update;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select x.* into s from public.shop_sessions x where x.id=p_session_id and x.shop_id=shop for update;
  select m.role into actor_role from public.shop_memberships m where m.shop_id=shop and m.user_id=actor and m.revoked_at is null for share;
  if not found or actor_role not in ('worker'::public.shop_role,'owner'::public.shop_role) then raise exception 'not_authorized' using errcode='42501'; end if;
  request_hash:=sha256(convert_to(private.canonical_json_text(jsonb_build_object('sessionId',p_session_id,'attempt',p_closing_attempt_seq,'closeId',p_close_id,'blindContract',p_blind_contract)),'UTF8'));
  select c.* into prior from public.shop_session_closes c where c.shop_id=shop and c.close_id=p_close_id;
  if found then
    if prior.request_hash<>request_hash then raise exception 'close_id_conflict' using errcode='P0001'; end if;
    return public.get_session_close_result(shop,p_session_id);
  end if;
  if exists(select 1 from public.shop_session_closes c where c.shop_id=shop and c.session_id=p_session_id) or s.state='closed' then
    raise exception 'session_already_closed' using errcode='P0001';
  end if;
  if s.state<>'closing' then raise exception 'illegal_transition' using errcode='P0001'; end if;
  select h.seq into attempt from public.shop_session_state_history h where h.shop_id=shop and h.session_id=p_session_id and h.to_state='closing' order by h.seq desc limit 1;
  if attempt is distinct from p_closing_attempt_seq then raise exception 'attempt_stale' using errcode='P0001'; end if;
  select * into derived from private.close_derived_prerequisites(shop,p_session_id,attempt);
  if derived.cash_status<>'satisfied' or derived.stock_status='missing' then
    select array_agg(b.blocker_code order by b.blocker_code) into blockers from private.shop_session_close_blockers(p_session_id) b;
    raise exception 'close_blocked' using errcode='P0001',detail=coalesce(array_to_string(blockers,','),'evidence_missing');
  end if;
  closed_row:=private.transition_shop_session(p_session_id,shop,'closing','closed',actor,actor_role);
  select h.seq into closed_seq from public.shop_session_state_history h where h.shop_id=shop and h.session_id=p_session_id and h.to_state='closed' order by h.seq desc limit 1;
  perform set_config('avyl.close_write','trusted',true);
  insert into public.shop_session_closes(shop_id,close_id,session_id,closing_attempt_seq,closing_to_state,closed_history_seq,closed_to_state,
    mode,cash_status,stock_status,cash_count_id,stock_count_id,request_hash)
  values(shop,p_close_id,p_session_id,attempt,'closing',closed_seq,'closed','normal','satisfied',derived.stock_status,derived.cash_count_id,derived.stock_count_id,request_hash);
  perform set_config('avyl.close_write','',true);
  return public.get_session_close_result(shop,p_session_id);
end;
$function$;

create function public.close_shop_session_with_exception(p_session_id uuid,p_closing_attempt_seq integer,p_close_id uuid,p_reason_code text,p_note text,p_acknowledged_items text[])
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); shop uuid; actor_role public.shop_role; s public.shop_sessions; attempt integer;
  derived record; expected_items text[]; request_hash bytea; prior public.shop_session_closes; v_closed_at timestamptz; closed_seq integer; item text;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  p_note:=nullif(p_note,'');
  select x.shop_id into shop from public.shop_sessions x where x.id=p_session_id;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  perform 1 from public.shops sh where sh.id=shop for no key update;
  select x.* into s from public.shop_sessions x where x.id=p_session_id and x.shop_id=shop for update;
  select m.role into actor_role from public.shop_memberships m where m.shop_id=shop and m.user_id=actor and m.revoked_at is null for share;
  if not found or actor_role<>'owner'::public.shop_role then raise exception 'not_authorized' using errcode='42501'; end if;
  request_hash:=sha256(convert_to(private.canonical_json_text(jsonb_build_object('sessionId',p_session_id,'attempt',p_closing_attempt_seq,'closeId',p_close_id,'reasonCode',p_reason_code,'note',p_note,'acknowledgedItems',p_acknowledged_items)),'UTF8'));
  select c.* into prior from public.shop_session_closes c where c.shop_id=shop and c.close_id=p_close_id;
  if found then
    if prior.request_hash<>request_hash then raise exception 'close_id_conflict' using errcode='P0001'; end if;
    return public.get_session_close_result(shop,p_session_id);
  end if;
  if exists(select 1 from public.shop_session_closes c where c.shop_id=shop and c.session_id=p_session_id) or s.state='closed' then raise exception 'session_already_closed' using errcode='P0001'; end if;
  if s.state<>'closing' then raise exception 'illegal_transition' using errcode='P0001'; end if;
  select h.seq into attempt from public.shop_session_state_history h where h.shop_id=shop and h.session_id=p_session_id and h.to_state='closing' order by h.seq desc limit 1;
  if attempt is distinct from p_closing_attempt_seq then raise exception 'attempt_stale' using errcode='P0001'; end if;
  select * into derived from private.close_derived_prerequisites(shop,p_session_id,attempt);
  select coalesce(array_agg(x.item_code order by x.item_code),'{}'::text[]) into expected_items from (
    select 'cash_count_missing'::text item_code where derived.cash_status='missing'
    union all select 'stock_count_missing'::text where derived.stock_status='missing'
  ) x;
  if cardinality(expected_items)=0 then raise exception 'no_exception_needed' using errcode='P0001'; end if;
  if p_acknowledged_items is distinct from expected_items then raise exception 'missing_items_changed' using errcode='P0001'; end if;
  if p_reason_code not in ('worker_unavailable','physical_count_unavailable','device_or_system_failure','unresolved_operation_recovery','operational_emergency') then raise exception 'reason_invalid' using errcode='P0001'; end if;
  if p_note is not null and (length(p_note) not between 1 and 200 or p_note ~ '[[:cntrl:]]' or p_note ~ '[0-9]{13,}') then raise exception 'reason_invalid' using errcode='P0001'; end if;
  v_closed_at:=clock_timestamp(); select coalesce(max(h.seq),0)+1 into closed_seq from public.shop_session_state_history h where h.session_id=p_session_id;
  perform set_config('avyl.session_lifecycle','trusted',true);
  update public.shop_sessions set state='closed',closed_at=v_closed_at,closed_by=actor where id=p_session_id and shop_id=shop;
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
    values(p_session_id,shop,closed_seq,'closing','closed',actor,actor_role,v_closed_at);
  perform set_config('avyl.session_lifecycle','untrusted',true);
  perform set_config('avyl.close_write','trusted',true);
  insert into public.shop_session_closes(shop_id,close_id,session_id,closing_attempt_seq,closing_to_state,closed_history_seq,closed_to_state,
    mode,cash_status,stock_status,cash_count_id,stock_count_id,request_hash)
  values(shop,p_close_id,p_session_id,attempt,'closing',closed_seq,'closed','exception',
    case when derived.cash_status='satisfied' then 'satisfied' else 'missing_excepted' end,
    case when derived.stock_status in ('satisfied','grandfathered_exempt') then derived.stock_status else 'missing_excepted' end,
    derived.cash_count_id,derived.stock_count_id,request_hash);
  insert into public.shop_session_close_exceptions(shop_id,close_id,reason_code,note,authorized_by,authorizing_role)
    values(shop,p_close_id,p_reason_code,p_note,actor,'owner');
  foreach item in array expected_items loop
    insert into public.shop_session_close_exception_items(shop_id,close_id,item_code) values(shop,p_close_id,item);
  end loop;
  perform set_config('avyl.close_write','',true);
  return public.get_session_close_result(shop,p_session_id);
end;
$function$;

create function public.get_session_close_result(p_shop_id uuid,p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); member_role public.shop_role; c public.shop_session_closes; cash public.cash_counts; ex public.shop_session_close_exceptions; items jsonb;
begin
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.role into member_role from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select x.* into c from public.shop_session_closes x where x.shop_id=p_shop_id and x.session_id=p_session_id;
  if not found then return jsonb_build_object('state',(select s.state from public.shop_sessions s where s.shop_id=p_shop_id and s.id=p_session_id),'closeResult',null); end if;
  select x.* into cash from public.cash_counts x where x.shop_id=p_shop_id and x.id=c.cash_count_id;
  select x.* into ex from public.shop_session_close_exceptions x where x.shop_id=p_shop_id and x.close_id=c.close_id;
  select coalesce(jsonb_agg(i.item_code order by i.item_code),'[]'::jsonb) into items from public.shop_session_close_exception_items i where i.shop_id=p_shop_id and i.close_id=c.close_id;
  return jsonb_build_object('state','closed','closeId',c.close_id,'sessionId',p_session_id,'closingAttemptSeq',c.closing_attempt_seq,
    'mode',c.mode,'cashStatus',c.cash_status,'stockStatus',c.stock_status,'cashCountId',c.cash_count_id,'stockCountId',c.stock_count_id,
    'expectedCents',case when cash.expected_cents is null then null else cash.expected_cents::text end,
    'countedCents',case when cash.id is null then null else cash.counted_cents::text end,
    'varianceCents',case when cash.variance_cents is null then null else cash.variance_cents::text end,
    'retainedTargetCents',case when cash.petty_cash_target_cents is null then null else cash.petty_cash_target_cents::text end,
    'retainedCents',case when cash.retained_expected_cents is null then null else cash.retained_expected_cents::text end,
    'expectedDepositCents',case when cash.expected_deposit_cents is null then null else cash.expected_deposit_cents::text end,
    'basisClass',case when cash.id is null then 'not_verified' when cash.basis_source='carried_uncounted' then 'not_verified' when cash.basis_source='none' then 'none' else 'counted' end,
    'exception',case when ex.close_id is null then null else jsonb_build_object('reasonCode',ex.reason_code,'note',case when member_role='owner' then ex.note else null end,'missingItems',items) end,
    'closedBy',(select h.changed_by from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=p_session_id and h.seq=c.closed_history_seq),
    'closedAt',(select h.changed_at from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=p_session_id and h.seq=c.closed_history_seq));
end;
$function$;

create function public.get_session_close_prerequisites(p_shop_id uuid,p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare actor uuid:=(select auth.uid()); attempt integer; derived record; missing text[];
begin
  if actor is null or not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  select h.seq into attempt from public.shop_session_state_history h where h.shop_id=p_shop_id and h.session_id=p_session_id and h.to_state='closing' order by h.seq desc limit 1;
  if attempt is null then return jsonb_build_object('state','not_closing','missingItems','[]'::jsonb); end if;
  select * into derived from private.close_derived_prerequisites(p_shop_id,p_session_id,attempt);
  select coalesce(array_agg(item order by item),'{}'::text[]) into missing from (
    select 'cash_count_missing'::text item where derived.cash_status='missing'
    union all select 'stock_count_missing'::text where derived.stock_status='missing'
  ) x;
  return jsonb_build_object('state','closing','closingAttemptSeq',attempt,'cashStatus',derived.cash_status,'stockStatus',derived.stock_status,'missingItems',to_jsonb(missing));
end;
$function$;

create or replace function public.close_shop_session(p_session_id uuid)
returns public.shop_sessions language plpgsql security definer set search_path = '' as $function$
declare shop uuid; attempt integer;
begin
  select s.shop_id into shop from public.shop_sessions s where s.id=p_session_id;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  select h.seq into attempt from public.shop_session_state_history h where h.shop_id=shop and h.session_id=p_session_id and h.to_state='closing' order by h.seq desc limit 1;
  if exists(select 1 from public.closing_regime_activations a where a.shop_id=shop) then
    raise exception 'close_client_required' using errcode='P0001';
  end if;
  return private.transition_session_for_actor(p_session_id,'closing','closed');
end;
$function$;

-- Add the 11.5 closing-regime boundary to the existing canonical transition lock.
create or replace function private.transition_shop_session(
  target_session_id uuid,target_shop_id uuid,expected_from public.shop_session_state,
  target_state public.shop_session_state,actor_id uuid,actor_membership_role public.shop_role
)
returns public.shop_sessions language plpgsql security definer set search_path = '' as $function$
declare session_row public.shop_sessions; next_seq integer; transition_time timestamptz; closing_regime boolean;
begin
  perform set_config('avyl.session_lifecycle','trusted',true);
  perform 1 from public.shops s where s.id=target_shop_id for no key update;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select s.* into session_row from public.shop_sessions s where s.id=target_session_id and s.shop_id=target_shop_id for update;
  if not found then raise exception 'session_not_found' using errcode='P0002'; end if;
  perform 1 from public.shop_memberships m where m.shop_id=target_shop_id and m.user_id=actor_id and m.role=actor_membership_role and m.revoked_at is null for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  closing_regime:=exists(select 1 from public.closing_regime_activations a where a.shop_id=target_shop_id);
  if session_row.state<>expected_from then raise exception 'illegal_transition' using errcode='P0001'; end if;
  if expected_from='closing' and target_state='active'
    and (closing_regime or exists(select 1 from public.stock_count_regime_activations a where a.shop_id=target_shop_id))
    and actor_membership_role<>'owner' then raise exception 'not_authorized' using errcode='42501'; end if;
  if target_state='closing'
    and (closing_regime or exists(select 1 from public.stock_count_regime_activations a where a.shop_id=target_shop_id))
    and current_setting('avyl.blind_contract',true) is distinct from '3' then
    raise exception 'stock_count_client_required' using errcode='P0001';
  end if;
  transition_time:=clock_timestamp();
  if target_state='closed' then
    if exists(select 1 from private.shop_session_close_blockers(target_session_id)) then raise exception 'close_blocked' using errcode='P0001'; end if;
    update public.shop_sessions set state='closed',closed_at=transition_time,closed_by=actor_id where id=target_session_id returning * into session_row;
  else
    update public.shop_sessions set state=target_state,closed_at=null,closed_by=null where id=target_session_id returning * into session_row;
  end if;
  -- The locked session makes its history sequence allocation serial.
  select coalesce(max(h.seq),0)+1 into next_seq from public.shop_session_state_history h where h.session_id=target_session_id and h.shop_id=target_shop_id;
  insert into public.shop_session_state_history(session_id,shop_id,seq,from_state,to_state,changed_by,actor_role,changed_at)
    values(target_session_id,target_shop_id,next_seq,expected_from,target_state,actor_id,actor_membership_role,transition_time);
  perform set_config('avyl.session_lifecycle','untrusted',true);
  return session_row;
end;
$function$;

revoke all on function public.get_cash_count_context(uuid,uuid),public.get_cash_visibility_state(uuid,uuid),
  public.cash_count(jsonb),public.get_cash_count_submit_status(uuid,uuid),public.get_cash_count_result(uuid,uuid),
  public.close_shop_session_v2(uuid,integer,uuid,jsonb),
  public.close_shop_session_with_exception(uuid,integer,uuid,text,text,text[]),
  public.get_session_close_result(uuid,uuid),public.get_session_close_prerequisites(uuid,uuid) from public,anon;
grant execute on function public.get_cash_count_context(uuid,uuid),public.get_cash_visibility_state(uuid,uuid),
  public.cash_count(jsonb),public.get_cash_count_submit_status(uuid,uuid),public.get_cash_count_result(uuid,uuid),
  public.close_shop_session_v2(uuid,integer,uuid,jsonb),
  public.close_shop_session_with_exception(uuid,integer,uuid,text,text,text[]),
  public.get_session_close_result(uuid,uuid),public.get_session_close_prerequisites(uuid,uuid) to authenticated;
revoke all on function private.cash_count_legacy_execute(jsonb,jsonb,jsonb,public.operations,uuid,uuid,uuid,uuid,uuid,bigint),
  private.assert_close_integrity(uuid,uuid,integer),private.check_close_integrity_trigger(),private.guard_close_evidence(),
  private.transition_shop_session(uuid,uuid,public.shop_session_state,public.shop_session_state,uuid,public.shop_role) from public,anon,authenticated,service_role;

commit;
