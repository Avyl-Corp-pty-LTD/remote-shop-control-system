begin;

-- Serialize with every operation claim: waits for in-flight claims to finish and blocks new ones until this
-- migration commits, so no v1 claim can commit against the pre-hardening semantics after the sweep.
lock table public.operations in share row exclusive mode;

-- Sprint 11.4 emergency version-gate hardening (review finding: a nonterminal v1 emergency created before
-- cutover could be RESUMED after cutover and execute business effects). Forward-only:
--  1. the resume branch of begin_operation consults the same versioned cutover gate as new claims;
--  2. the cutover sweep is re-run, so any nonterminal v1 emergency committed after the first cutover
--     migration is terminalized (fact-free) or stops the migration (business facts).

do $cutover$
declare r record; fact_count bigint;
begin
  for r in select o.shop_id,o.operation_id from public.operations o
            where o.operation_type='purchase.record_emergency' and o.payload_version=1
              and o.state in ('claimed','awaiting_dependencies') order by o.shop_id,o.operation_id loop
    select (select count(*) from public.purchases x where x.shop_id=r.shop_id and x.operation_id=r.operation_id)
         + (select count(*) from public.receipts x where x.shop_id=r.shop_id and x.operation_id=r.operation_id)
         + (select count(*) from public.inventory_movements x where x.shop_id=r.shop_id and x.operation_id=r.operation_id)
         + (select count(*) from public.expenses x where x.shop_id=r.shop_id and x.operation_id=r.operation_id)
         + (select count(*) from public.cash_movements x where x.shop_id=r.shop_id and x.operation_id=r.operation_id)
      into fact_count;
    if fact_count>0 then
      raise exception 'sprint_11_4_cutover_preflight: nonterminal emergency v1 operation % has business facts; stop for controlled investigation', r.operation_id using errcode='23514';
    end if;
    -- No facts and no guessed fields: terminalize the operation with its stored payload unchanged.
    perform set_config('avyl.operation_claim', r.shop_id::text||':'||r.operation_id::text, true);
    update public.operations set state='needs_attention', result_code='unsupported_payload_version',
      result_metadata='{}'::jsonb, processed_at=clock_timestamp()
     where shop_id=r.shop_id and operation_id=r.operation_id and state in ('claimed','awaiting_dependencies');
    perform set_config('avyl.operation_claim', '', true);
  end loop;
end $cutover$;

create or replace function private.begin_operation(p_envelope jsonb, p_expected_type text)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare
  p jsonb;
  actor uuid;
  member_id uuid;
  member_role public.shop_role;
  min_v integer;
  max_v integer;
  hash bytea;
  current_op public.operations;
  op_found boolean := false;
  inserted boolean := false;
  dep_state text;
  cycle_found boolean;
  policy jsonb;
  policy_provenance text;
  policy_dependencies text;
  policy_missing_session text;
  policy_gate text;
  gate_code text;
  envelope_membership uuid;
  origin_membership uuid;
  terminal_state text;
  terminal_code text;
begin
  p := private.parse_operation_envelope(p_envelope);
  actor := (select auth.uid());
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.id,m.role into member_id,member_role from public.shop_memberships m
   where m.shop_id=(p->>'shop_id')::uuid and m.user_id=actor and m.revoked_at is null for share;
  if not found then
    perform set_config('avyl.operation_execute', '', true);
    return private.preserve_revoked_operation(p_envelope,p_expected_type);
  end if;
  if (p->>'actor_id')::uuid<>actor then raise exception 'actor_mismatch' using errcode='42501'; end if;
  perform set_config('avyl.operation_execute','',true);
  if p->>'operation_type' is distinct from p_expected_type then raise exception 'operation_type_mismatch' using errcode='22023'; end if;
  policy := private.operation_execution_policy(p->>'operation_type',(p->>'payload_version')::integer);
  policy_provenance := policy->>'membershipProvenance';
  policy_dependencies := policy->>'dependencies';
  policy_missing_session := policy->>'missingSession';
  policy_gate := policy->>'gate';
  envelope_membership := nullif(p->>'actor_membership_id','')::uuid;
  -- Provenance routing happens before any lock, row, or dependency write, with
  -- the same lock order as the revoked path (preservation quota, then operation).
  if policy_provenance='required' and envelope_membership is not null and envelope_membership<>member_id then
    return private.preserve_revoked_operation(p_envelope,p_expected_type);
  end if;
  hash:=private.operation_semantic_hash(p);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended((p->>'shop_id')||':'||(p->>'operation_id'),0));
  perform set_config('avyl.operation_claim',(p->>'shop_id')||':'||(p->>'operation_id'),true);
  select o.* into current_op from public.operations o
   where o.shop_id=(p->>'shop_id')::uuid and o.operation_id=(p->>'operation_id')::uuid for update;
  op_found:=found;
  if op_found and current_op.actor_user_id<>actor then
    return jsonb_build_object('kind','conflict','operationId',(p->>'operation_id')::uuid,'code','operation_id_conflict');
  end if;
  if op_found and current_op.operation_type='sale.create' and current_op.payload_version=3
     and current_op.state='reserved' and current_op.reservation_expires_at<=clock_timestamp() then
    update public.operations set state='rejected',result_code='reservation_expired',
      result_metadata='{}',processed_at=clock_timestamp()
     where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
    return private.operation_result_json(current_op.shop_id,current_op.operation_id,false);
  end if;
  if op_found and current_op.operation_type='sale.create' and current_op.payload_version=3
     and current_op.state='rejected' and current_op.result_code in ('client_abandoned','reservation_expired') then
    return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
  end if;

  select t.min_payload_version,t.max_payload_version into min_v,max_v
    from public.operation_types t where t.code=p->>'operation_type';
  if not found then raise exception 'unsupported_operation_type' using errcode='22023'; end if;
  if (p->>'payload_version')::integer>max_v then raise exception 'payload_version_unsupported' using errcode='22023'; end if;
  if op_found and (current_op.operation_type is distinct from p->>'operation_type'
      or current_op.payload_version is distinct from (p->>'payload_version')::integer) then
    return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
  end if;

  if op_found and current_op.state='reserved' then
    if p->>'operation_type'<>'sale.create' or (p->>'payload_version')::integer<>3 then
      return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
    end if;
    insert into public.devices(shop_id,id,first_seen_by)
    values((p->>'shop_id')::uuid,(p->>'device_id')::uuid,actor) on conflict do nothing;
    perform private.enroll_device_actor((p->>'shop_id')::uuid,(p->>'device_id')::uuid,member_id);
    if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid
      and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint
      and o.result_code is distinct from 'actor_membership_revoked'
      and o.operation_id<>(p->>'operation_id')::uuid) then
      raise exception 'local_sequence_conflict' using errcode='23505';
    end if;
    update public.operations set semantic_hash=hash,actor_role=member_role,device_id=(p->>'device_id')::uuid,
      local_sequence=(p->>'local_sequence')::bigint,shop_session_id=(p->>'session_id')::uuid,
      client_created_at=(p->>'client_created_at')::timestamptz,timezone=p->>'timezone',
      client_app_version=p->>'client_app_version',state='claimed',reservation_expires_at=null
     where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
    inserted:=true;
  elsif op_found and current_op.semantic_hash<>hash then
    insert into public.operation_conflicts(shop_id,operation_id,first_conflicting_hash,last_attempt_actor)
    values(current_op.shop_id,current_op.operation_id,hash,actor)
    on conflict (shop_id,operation_id) do update
      set attempt_count=case when public.operation_conflicts.attempt_count<2147483647 then public.operation_conflicts.attempt_count+1 else public.operation_conflicts.attempt_count end,
          last_attempt_at=clock_timestamp(),last_attempt_actor=excluded.last_attempt_actor;
    return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
  end if;

  if not op_found and p->>'operation_type'='sale.create' and (p->>'payload_version')::integer=3 then
    raise exception 'operation_not_reserved' using errcode='42501';
  end if;

  if not inserted then
    insert into public.devices(shop_id,id,first_seen_by)
    values((p->>'shop_id')::uuid,(p->>'device_id')::uuid,actor) on conflict do nothing;
    perform private.enroll_device_actor((p->>'shop_id')::uuid,(p->>'device_id')::uuid,member_id);
    begin
      insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
        actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,client_app_version,state)
      values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->>'operation_type',(p->>'payload_version')::integer,1,hash,1,
        actor,member_role,(p->>'device_id')::uuid,(p->>'local_sequence')::bigint,(p->>'session_id')::uuid,
        (p->>'client_created_at')::timestamptz,p->>'timezone',p->>'client_app_version','claimed')
      on conflict (shop_id,operation_id) do nothing;
      inserted:=found;
    exception when unique_violation then
      if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid
        and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint
        and o.result_code is distinct from 'actor_membership_revoked' and o.operation_id<>(p->>'operation_id')::uuid) then
        raise exception 'local_sequence_conflict' using errcode='23505';
      end if;
      raise;
    end;
  end if;

  if not inserted then
    select o.* into current_op from public.operations o
     where o.shop_id=(p->>'shop_id')::uuid and o.operation_id=(p->>'operation_id')::uuid for update;
    if current_op.actor_user_id<>actor then raise exception 'not_authorized' using errcode='42501'; end if;
    if current_op.operation_type='sale.create' and current_op.payload_version=3
       and current_op.state='rejected' and current_op.result_code in ('client_abandoned','reservation_expired') then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    if current_op.semantic_hash<>hash then
      insert into public.operation_conflicts(shop_id,operation_id,first_conflicting_hash,last_attempt_actor)
      values(current_op.shop_id,current_op.operation_id,hash,actor)
      on conflict (shop_id,operation_id) do update
        set attempt_count=case when public.operation_conflicts.attempt_count<2147483647 then public.operation_conflicts.attempt_count+1 else public.operation_conflicts.attempt_count end,
            last_attempt_at=clock_timestamp(),last_attempt_actor=excluded.last_attempt_actor;
      return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
    end if;
    if current_op.state<>'awaiting_dependencies' then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    -- Resume of an existing nonterminal operation: the cutover gate applies to resumes too. An unsupported
    -- version is terminalized from its stored state and payload; it is never executed under current semantics.
    if current_op.payload_version<greatest(min_v,private.operation_minimum_gate(current_op.operation_type)) then
      update public.operations set state='needs_attention',result_code='unsupported_payload_version',processed_at=clock_timestamp()
       where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,false);
    end if;
    -- Policy replay: a nonterminal operation never gains authority after its
    -- first claim, and a legacy waiting row is terminalized here (never left
    -- blocking the device lane). Inert for the default policy.
    if policy_provenance<>'unchecked' or policy_gate is not null
       or policy_dependencies='require_empty' or policy_missing_session<>'await' then
      terminal_state:=null; terminal_code:=null;
      origin_membership:=private.operation_origin_membership(current_op.shop_id,current_op.actor_user_id,current_op.received_at);
      if policy_provenance<>'unchecked' and origin_membership is distinct from member_id then
        if policy_provenance='required' then terminal_state:='needs_attention'; terminal_code:='actor_membership_revoked';
        else terminal_state:='rejected'; terminal_code:='not_authorized'; end if;
      else
        gate_code:=private.run_operation_gate(policy_gate,member_role);
        if gate_code is not null then terminal_state:='rejected'; terminal_code:=gate_code;
        elsif policy_dependencies='require_empty' and exists(select 1 from public.operation_dependencies d
              where d.shop_id=current_op.shop_id and d.operation_id=current_op.operation_id) then
          terminal_state:='rejected'; terminal_code:='invalid_payload';
        elsif policy_missing_session='terminal_needs_attention' and not exists(select 1 from public.shop_sessions s
              where s.id=current_op.shop_session_id and s.shop_id=current_op.shop_id) then
          terminal_state:='needs_attention'; terminal_code:='session_unresolved';
        end if;
      end if;
      if terminal_state is not null then
        update public.operations set state=terminal_state,result_code=terminal_code,result_metadata='{}',processed_at=clock_timestamp()
         where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
        return private.operation_result_json(current_op.shop_id,current_op.operation_id,false);
      end if;
    end if;
    if not exists(select 1 from public.shop_sessions s where s.id=current_op.shop_session_id and s.shop_id=current_op.shop_id) then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    cycle_found:=private.operation_dependency_cycle(current_op.shop_id,current_op.operation_id);
    if cycle_found then
      update public.operations set state='rejected',result_code='dependency_cycle',processed_at=clock_timestamp()
       where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,false);
    end if;
    select private.evaluate_operation_dependencies(current_op.shop_id,
      coalesce(jsonb_agg(to_jsonb(d.depends_on_operation_id::text) order by d.depends_on_operation_id::text collate "C"),'[]'::jsonb))
      into dep_state from public.operation_dependencies d where d.shop_id=current_op.shop_id and d.operation_id=current_op.operation_id;
    if dep_state='failed' then
      update public.operations set state='needs_attention',result_code='dependency_failed',processed_at=clock_timestamp()
       where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,false);
    elsif dep_state='pending' then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    perform set_config('avyl.operation_execute',current_op.shop_id::text||':'||current_op.operation_id::text,true);
    return jsonb_build_object('kind','execute','operationId',current_op.operation_id,'replayed',false,'state','awaiting_dependencies');
  end if;

  if (p->>'payload_version')::integer<greatest(min_v,private.operation_minimum_gate(p->>'operation_type')) then
    insert into public.operation_payloads(shop_id,operation_id,payload) values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->'payload');
    update public.operations set state='needs_attention',result_code='unsupported_payload_version',processed_at=clock_timestamp()
     where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid
    and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint
    and o.result_code is distinct from 'actor_membership_revoked' and o.operation_id<>(p->>'operation_id')::uuid) then
    raise exception 'local_sequence_conflict' using errcode='23505';
  end if;
  insert into public.operation_payloads(shop_id,operation_id,payload) values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->'payload');

  -- New claim policy: gate, dependency shape, then provenance, all before any
  -- dependency row is written. Inert for the default policy.
  if policy_provenance<>'unchecked' or policy_gate is not null or policy_dependencies='require_empty' then
    terminal_state:=null; terminal_code:=null;
    gate_code:=private.run_operation_gate(policy_gate,member_role);
    if gate_code is not null then terminal_state:='rejected'; terminal_code:=gate_code;
    elsif policy_dependencies='require_empty' and jsonb_array_length(p->'dependencies')>0 then
      terminal_state:='rejected'; terminal_code:='invalid_payload';
    elsif policy_provenance='required' and envelope_membership is null then
      terminal_state:='rejected'; terminal_code:='not_authorized';
    elsif policy_provenance='checked_when_present' and envelope_membership is not null and envelope_membership<>member_id then
      terminal_state:='rejected'; terminal_code:='not_authorized';
    end if;
    if terminal_state is not null then
      update public.operations set state=terminal_state,result_code=terminal_code,result_metadata='{}',processed_at=clock_timestamp()
       where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
      return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
    end if;
  end if;

  if policy_dependencies='require_empty' then
    -- No dependency rows exist and none are evaluated: this operation can never
    -- enter AWAITING_DEPENDENCIES because of caller-supplied dependencies.
    if not exists(select 1 from public.shop_sessions s where s.id=(p->>'session_id')::uuid and s.shop_id=(p->>'shop_id')::uuid) then
      if policy_missing_session='terminal_needs_attention' then
        update public.operations set state='needs_attention',result_code='session_unresolved',result_metadata='{}',processed_at=clock_timestamp()
         where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
      else
        update public.operations set state='awaiting_dependencies',result_code='session_unresolved',result_metadata='{}',processed_at=clock_timestamp()
         where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
      end if;
      return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
    end if;
    perform set_config('avyl.operation_execute',(p->>'shop_id')||':'||(p->>'operation_id'),true);
    return jsonb_build_object('kind','execute','operationId',(p->>'operation_id')::uuid,'replayed',false,'state','claimed');
  end if;

  insert into public.operation_dependencies(shop_id,operation_id,depends_on_operation_id)
    select (p->>'shop_id')::uuid,(p->>'operation_id')::uuid,(value#>>'{}')::uuid from jsonb_array_elements(p->'dependencies') d(value);
  cycle_found:=private.operation_dependency_cycle((p->>'shop_id')::uuid,(p->>'operation_id')::uuid);
  if cycle_found then
    update public.operations set state='rejected',result_code='dependency_cycle',processed_at=clock_timestamp()
     where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  if not exists(select 1 from public.shop_sessions s where s.id=(p->>'session_id')::uuid and s.shop_id=(p->>'shop_id')::uuid) then
    update public.operations set state='awaiting_dependencies',result_code='session_unresolved',result_metadata='{}',processed_at=clock_timestamp()
     where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  dep_state:=private.evaluate_operation_dependencies((p->>'shop_id')::uuid,p->'dependencies');
  if dep_state='failed' then
    update public.operations set state='needs_attention',result_code='dependency_failed',processed_at=clock_timestamp()
     where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  elsif dep_state='pending' then
    update public.operations set state='awaiting_dependencies',result_code='dependencies_pending',processed_at=clock_timestamp()
     where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  perform set_config('avyl.operation_execute',(p->>'shop_id')||':'||(p->>'operation_id'),true);
  return jsonb_build_object('kind','execute','operationId',(p->>'operation_id')::uuid,'replayed',false,'state','claimed');
end;
$function$;

commit;
