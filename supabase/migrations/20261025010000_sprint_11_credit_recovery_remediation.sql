begin;

-- Credit recovery is scoped to the actor's one v3 credit sale. The same
-- operation advisory lock used by create_sale serializes this resolution with
-- an in-flight or late create_sale request.
create or replace function public.resolve_credit_sale(p_shop_id uuid, p_operation_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare
  actor uuid := (select auth.uid());
  member_role public.shop_role;
  operation_row public.operations;
  operation_payload jsonb;
  synthetic_device uuid;
  synthetic_session uuid;
  synthetic_hash bytea;
begin
  if actor is null or p_shop_id is null or p_operation_id is null then
    raise exception 'not_authorized' using errcode='42501';
  end if;

  select m.role into member_role from public.shop_memberships m
   where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null for share;
  if not found or member_role <> 'worker' then
    raise exception 'not_authorized' using errcode='42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_shop_id::text || ':' || p_operation_id::text, 0)
  );
  select o.* into operation_row from public.operations o
   where o.shop_id=p_shop_id and o.operation_id=p_operation_id for update;

  if found then
    -- Do not reveal another actor's operation or allow a recovery request to
    -- mutate it. A generic conflict is safe to return to this caller.
    if operation_row.actor_user_id <> actor
       or operation_row.operation_type <> 'sale.create'
       or operation_row.payload_version <> 3 then
      return jsonb_build_object(
        'kind','conflict','operationId',p_operation_id,'code','operation_id_conflict'
      );
    end if;

    if operation_row.result_code = 'client_abandoned' and operation_row.state = 'rejected' then
      return private.operation_result_json(p_shop_id,p_operation_id,true);
    end if;

    select p.payload into operation_payload from public.operation_payloads p
     where p.shop_id=p_shop_id and p.operation_id=p_operation_id;
    if operation_payload is null or not exists (
      select 1 from jsonb_array_elements(
        case when jsonb_typeof(operation_payload->'payments')='array'
          then operation_payload->'payments' else '[]'::jsonb end
      ) payment(value) where payment.value->>'method'='credit'
    ) then
      return jsonb_build_object(
        'kind','conflict','operationId',p_operation_id,'code','operation_id_conflict'
      );
    end if;

    if operation_row.state in ('accepted','rejected','needs_attention') then
      return private.operation_result_json(p_shop_id,p_operation_id,true);
    end if;

    -- Claimed or awaiting v3 credit work has no committed business effects.
    -- The operation lock proves no create_sale execution is still in flight.
    perform set_config('avyl.operation_claim',p_shop_id::text || ':' || p_operation_id::text,true);
    update public.operations
       set state='rejected',result_code='client_abandoned',result_metadata='{}',processed_at=clock_timestamp()
     where shop_id=p_shop_id and operation_id=p_operation_id
       and state in ('claimed','awaiting_dependencies');
    perform set_config('avyl.operation_claim','',true);
    return private.operation_result_json(p_shop_id,p_operation_id,false);
  end if;

  -- An absent row means the original RPC has not entered the operation lock.
  -- Persist a minimal canonical terminal operation before releasing the local
  -- pointer. Its private payload contains no customer or sale data.
  synthetic_device := gen_random_uuid();
  synthetic_session := gen_random_uuid();
  synthetic_hash := sha256(convert_to(private.canonical_json_text(jsonb_build_object(
    'hashVersion',1,
    'operationType','sale.create',
    'payloadVersion',3,
    'shopId',p_shop_id,
    'sessionId',synthetic_session,
    'deviceId',synthetic_device,
    'localSequence',1,
    'dependencyIds','[]'::jsonb,
    'payload','{}'::jsonb
  )),'UTF8'));

  insert into public.devices(shop_id,id,first_seen_by)
  values(p_shop_id,synthetic_device,actor);
  perform set_config('avyl.operation_claim',p_shop_id::text || ':' || p_operation_id::text,true);
  insert into public.operations(
    shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
    actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,
    client_app_version,state
  ) values (
    p_shop_id,p_operation_id,'sale.create',3,1,synthetic_hash,1,
    actor,member_role,synthetic_device,1,synthetic_session,clock_timestamp(),'Africa/Johannesburg',
    null,'claimed'
  );
  insert into public.operation_payloads(shop_id,operation_id,payload)
  values(p_shop_id,p_operation_id,'{}'::jsonb);
  update public.operations
     set state='rejected',result_code='client_abandoned',result_metadata='{}',processed_at=clock_timestamp()
   where shop_id=p_shop_id and operation_id=p_operation_id;
  perform set_config('avyl.operation_claim','',true);
  return private.operation_result_json(p_shop_id,p_operation_id,false);
end;
$function$;

revoke all on function public.resolve_credit_sale(uuid,uuid) from public,anon;
grant execute on function public.resolve_credit_sale(uuid,uuid) to authenticated;

-- A fenced absent operation uses a private synthetic semantic hash. Same-actor
-- replays must receive that durable terminal result before ordinary hash
-- conflict handling, so the original late envelope can never execute.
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
  inserted boolean := false;
  dep_state text;
  cycle_found boolean;
begin
  p := private.parse_operation_envelope(p_envelope);
  actor := (select auth.uid());
  if actor is null then raise exception 'not_authorized' using errcode='42501'; end if;
  select m.id, m.role into member_id, member_role from public.shop_memberships m
   where m.shop_id=(p->>'shop_id')::uuid and m.user_id=actor and m.revoked_at is null for share;
  if not found then
    perform set_config('avyl.operation_execute', '', true);
    return private.preserve_revoked_operation(p_envelope, p_expected_type);
  end if;
  if (p->>'actor_id')::uuid <> actor then raise exception 'actor_mismatch' using errcode='42501'; end if;
  perform set_config('avyl.operation_execute', '', true);
  if p->>'operation_type' is distinct from p_expected_type then raise exception 'operation_type_mismatch' using errcode='22023'; end if;
  hash := private.operation_semantic_hash(p);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended((p->>'shop_id')||':'||(p->>'operation_id'),0));
  perform set_config('avyl.operation_claim',(p->>'shop_id')||':'||(p->>'operation_id'),true);
  select o.* into current_op from public.operations o
   where o.shop_id=(p->>'shop_id')::uuid and o.operation_id=(p->>'operation_id')::uuid for update;
  if found and current_op.actor_user_id <> actor then
    return jsonb_build_object('kind','conflict','operationId',(p->>'operation_id')::uuid,'code','operation_id_conflict');
  end if;
  if found and current_op.operation_type='sale.create' and current_op.payload_version=3
     and current_op.state='rejected' and current_op.result_code='client_abandoned' then
    return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
  end if;
  if found and current_op.semantic_hash <> hash then
    insert into public.operation_conflicts(shop_id,operation_id,first_conflicting_hash,last_attempt_actor)
    values(current_op.shop_id,current_op.operation_id,hash,actor)
    on conflict (shop_id,operation_id) do update
      set attempt_count=case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count+1 else public.operation_conflicts.attempt_count end,
          last_attempt_at=clock_timestamp(),last_attempt_actor=excluded.last_attempt_actor;
    return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
  end if;
  select t.min_payload_version,t.max_payload_version into min_v,max_v
    from public.operation_types t where t.code=p->>'operation_type';
  if not found then raise exception 'unsupported_operation_type' using errcode='22023'; end if;
  if (p->>'payload_version')::integer > max_v then raise exception 'payload_version_unsupported' using errcode='22023'; end if;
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
    inserted := found;
  exception when unique_violation then
    if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid
      and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint
      and o.result_code is distinct from 'actor_membership_revoked'
      and o.operation_id<>(p->>'operation_id')::uuid) then
      raise exception 'local_sequence_conflict' using errcode='23505';
    end if;
    raise;
  end;
  if not inserted then
    select o.* into current_op from public.operations o
     where o.shop_id=(p->>'shop_id')::uuid and o.operation_id=(p->>'operation_id')::uuid for update;
    if current_op.actor_user_id <> actor then raise exception 'not_authorized' using errcode='42501'; end if;
    if current_op.operation_type='sale.create' and current_op.payload_version=3
       and current_op.state='rejected' and current_op.result_code='client_abandoned' then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    if current_op.semantic_hash <> hash then
      insert into public.operation_conflicts(shop_id,operation_id,first_conflicting_hash,last_attempt_actor)
      values(current_op.shop_id,current_op.operation_id,hash,actor)
      on conflict (shop_id,operation_id) do update
        set attempt_count=case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count+1 else public.operation_conflicts.attempt_count end,
            last_attempt_at=clock_timestamp(),last_attempt_actor=excluded.last_attempt_actor;
      return jsonb_build_object('kind','conflict','operationId',current_op.operation_id,'code','operation_id_conflict');
    end if;
    if current_op.state <> 'awaiting_dependencies' then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    if not exists(select 1 from public.shop_sessions s where s.id=current_op.shop_session_id and s.shop_id=current_op.shop_id) then
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,true);
    end if;
    cycle_found := private.operation_dependency_cycle(current_op.shop_id,current_op.operation_id);
    if cycle_found then
      update public.operations set state='rejected',result_code='dependency_cycle',processed_at=clock_timestamp()
       where shop_id=current_op.shop_id and operation_id=current_op.operation_id;
      return private.operation_result_json(current_op.shop_id,current_op.operation_id,false);
    end if;
    select private.evaluate_operation_dependencies(current_op.shop_id,
      coalesce(jsonb_agg(to_jsonb(d.depends_on_operation_id::text) order by d.depends_on_operation_id::text collate "C"),'[]'::jsonb))
      into dep_state from public.operation_dependencies d
     where d.shop_id=current_op.shop_id and d.operation_id=current_op.operation_id;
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
  if (p->>'payload_version')::integer < min_v then
    insert into public.operation_payloads(shop_id,operation_id,payload)
    values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->'payload');
    update public.operations set state='needs_attention',result_code='unsupported_payload_version',processed_at=clock_timestamp()
     where shop_id=(p->>'shop_id')::uuid and operation_id=(p->>'operation_id')::uuid;
    return private.operation_result_json((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,false);
  end if;
  if exists(select 1 from public.operations o where o.shop_id=(p->>'shop_id')::uuid
    and o.device_id=(p->>'device_id')::uuid and o.local_sequence=(p->>'local_sequence')::bigint
    and o.result_code is distinct from 'actor_membership_revoked'
    and o.operation_id<>(p->>'operation_id')::uuid) then
    raise exception 'local_sequence_conflict' using errcode='23505';
  end if;
  insert into public.operation_payloads(shop_id,operation_id,payload)
  values((p->>'shop_id')::uuid,(p->>'operation_id')::uuid,p->'payload');
  insert into public.operation_dependencies(shop_id,operation_id,depends_on_operation_id)
  select (p->>'shop_id')::uuid,(p->>'operation_id')::uuid,(value#>>'{}')::uuid
    from jsonb_array_elements(p->'dependencies') d(value);
  cycle_found := private.operation_dependency_cycle((p->>'shop_id')::uuid,(p->>'operation_id')::uuid);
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
  dep_state := private.evaluate_operation_dependencies((p->>'shop_id')::uuid,p->'dependencies');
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
revoke all on function private.begin_operation(jsonb,text) from public,anon,authenticated,service_role;

-- The directory is a Worker-facing projection. Shop scoping now happens in a
-- narrow RPC, so the projection does not need tenancy or identity metadata.
drop view public.customer_directory;
drop function private.read_customer_directory(uuid);
create function private.read_customer_directory(target_shop uuid)
returns table(customer_id uuid,name text,surname text,phone_e164 text)
language sql stable security definer set search_path=''
as $function$
  select c.id,p.name,p.surname,p.phone_e164
    from public.customers c
    join lateral (
      select p0.name,p0.surname,p0.phone_e164
        from public.customer_profile_versions p0
       where p0.shop_id=c.shop_id and p0.customer_id=c.id
       order by p0.version_no desc limit 1
    ) p on true
   where (target_shop is null or c.shop_id=target_shop)
     and private.is_active_shop_member(c.shop_id)
$function$;
create view public.customer_directory with (security_invoker=true)
as select (r).* from private.read_customer_directory(null::uuid) r;

create or replace function public.search_worker_credit_customers(p_shop_id uuid,p_search text)
returns table(customer_id uuid,name text,surname text,phone_e164 text)
language plpgsql stable security definer set search_path=''
as $function$
declare actor uuid := (select auth.uid()); search_term text := btrim(regexp_replace(coalesce(p_search,''),'[[:space:]]+',' ','g'));
begin
  if actor is null or p_shop_id is null or char_length(search_term) < 2 or char_length(search_term) > 80
     or not exists(select 1 from public.shop_memberships m
       where m.shop_id=p_shop_id and m.user_id=actor and m.role='worker' and m.revoked_at is null) then
    if actor is null or p_shop_id is null or not exists(select 1 from public.shop_memberships m
       where m.shop_id=p_shop_id and m.user_id=actor and m.role='worker' and m.revoked_at is null) then
      raise exception 'not_authorized' using errcode='42501';
    end if;
    return;
  end if;
  return query
  select d.customer_id,d.name,d.surname,d.phone_e164
    from private.read_customer_directory(p_shop_id) d
   where position(lower(search_term) in lower(d.name)) > 0
      or position(lower(search_term) in lower(d.surname)) > 0
      or position(lower(search_term) in lower(coalesce(d.phone_e164,''))) > 0
      or position(lower(search_term) in lower(d.name || ' ' || d.surname)) > 0
   order by d.name,d.surname,d.customer_id
   limit 12;
end;
$function$;

revoke all on function private.read_customer_directory(uuid) from public,anon,authenticated;
revoke all on function private.read_customer_directory(uuid) from service_role;
revoke all on function public.search_worker_credit_customers(uuid,text) from public,anon,service_role;
grant execute on function public.search_worker_credit_customers(uuid,text) to authenticated;
revoke all on public.customer_directory from public,anon,authenticated,service_role;

commit;
