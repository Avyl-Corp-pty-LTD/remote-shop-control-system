begin;

-- Sprint 11.3 — Worker Expense Flow (frozen design).
--
-- One forward migration. No table, column, or constraint changes. It adds:
--   * a generic, immutable operation execution policy registry that
--     private.begin_operation consults (no operation-type branches in the kernel);
--   * Expense-only origin/current authority, Worker v1 denial, Worker v2 policy
--     helpers, and the Expense lane-safety rules (empty dependencies, missing
--     session is terminal);
--   * the preservation predicate for rotated memberships;
--   * Owner-only expense detail reads and own-or-Owner sibling cash reads;
--   * the Owner "submitted expense attempt not recorded" keyset reader.
--
-- Sale.create, credit and every other operation keep the default policy
-- (unchecked / allow_wait / await / no gate). Their kernel statements are
-- unchanged in effect and order. Deferred hardening D-1 (Sale server-side
-- membership provenance) is intentionally NOT implemented here.

-- ---------------------------------------------------------------------------
-- 1. Execution policy registry
-- ---------------------------------------------------------------------------
create function private.operation_execution_policy(p_operation_type text, p_payload_version integer)
returns jsonb language sql immutable set search_path = ''
as $function$
  select case
    when p_operation_type = 'expense.record' and p_payload_version = 1 then
      jsonb_build_object('membershipProvenance', 'checked_when_present', 'dependencies', 'allow_wait',
        'missingSession', 'await', 'gate', 'expense_worker_v1')
    when p_operation_type = 'expense.record' and p_payload_version = 2 then
      jsonb_build_object('membershipProvenance', 'required', 'dependencies', 'require_empty',
        'missingSession', 'terminal_needs_attention', 'gate', null)
    else
      jsonb_build_object('membershipProvenance', 'unchecked', 'dependencies', 'allow_wait',
        'missingSession', 'await', 'gate', null)
  end
$function$;

-- Named execution gates return the REJECTED result code that denies execution,
-- or NULL when the current role may proceed.
create function private.run_operation_gate(p_gate text, p_current_role public.shop_role)
returns text language sql immutable set search_path = ''
as $function$
  select case when p_gate = 'expense_worker_v1' and p_current_role = 'worker'::public.shop_role then 'not_authorized' end
$function$;

-- The membership that was active for this actor when the operation was first
-- claimed, derived from the append-only membership history.
create function private.operation_origin_membership(p_shop_id uuid, p_actor uuid, p_at timestamptz)
returns uuid language sql stable security definer set search_path = ''
as $function$
  select m.id from public.shop_memberships m
   where m.shop_id = p_shop_id and m.user_id = p_actor and m.created_at <= p_at
     and (m.revoked_at is null or m.revoked_at > p_at)
   order by m.created_at desc, m.id desc limit 1
$function$;

-- ---------------------------------------------------------------------------
-- 2. Worker Expense policy helpers (canonical server authority)
-- ---------------------------------------------------------------------------
create function private.worker_expense_category_allowed(p_code text)
returns boolean language sql immutable set search_path = ''
as $function$
  select coalesce(p_code in ('purchase_transport', 'supplies', 'repairs_maintenance', 'utilities', 'other'), false)
$function$;

create function private.worker_expense_fixed_label(p_code text)
returns text language sql immutable set search_path = ''
as $function$
  select case p_code when 'purchase_transport' then 'Transport' when 'supplies' then 'Supplies'
    when 'repairs_maintenance' then 'Repairs and maintenance' when 'utilities' then 'Utilities' end
$function$;

-- Whitespace set shared with the TypeScript mirror. U+FEFF is a format
-- character, not whitespace, so it is rejected by the control/format guard.
create function private.normalize_expense_note(p_note text)
returns text language sql immutable set search_path = ''
as $function$
  select btrim(regexp_replace(p_note, '[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'), ' ')
$function$;

-- Unicode control (Cc) and format (Cf) characters, enumerated so SQL and the
-- TypeScript mirror use the same literal set.
create function private.contains_control_or_format(p_value text)
returns boolean language sql immutable set search_path = ''
as $function$
  select coalesce(p_value ~ '[\u0001-\u001f\u007f-\u009f\u00ad\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0001\U000e0020-\U000e007f]', true)
$function$;

-- The narrow Worker note guard: normalized 1-60 characters, no control/format
-- characters, and fewer than 13 ASCII digits overall (which also covers any
-- run of 13+ digits joined by the allowed separators). Defense in depth only;
-- it is not personal-information detection.
create function private.worker_expense_note_valid(p_note text)
returns boolean language sql immutable set search_path = ''
as $function$
  select p_note is not null
    and length(private.normalize_expense_note(p_note)) between 1 and 60
    and not private.contains_control_or_format(private.normalize_expense_note(p_note))
    and not private.contains_id_like_digits(private.normalize_expense_note(p_note))
    and length(regexp_replace(private.normalize_expense_note(p_note), '[^0-9]', '', 'g')) < 13
$function$;

-- Canonical frozen description, or NULL when an Other note is unacceptable.
create function private.worker_expense_canonical_description(p_code text, p_note text default null)
returns text language sql immutable set search_path = ''
as $function$
  select case
    when p_code = 'other' then
      case when private.worker_expense_note_valid(p_note) then 'Other: ' || private.normalize_expense_note(p_note) end
    else private.worker_expense_fixed_label(p_code)
  end
$function$;

-- Worker v2 authority/policy outcome for a structurally valid v2 payload:
-- NULL when allowed, otherwise '<state>:<code>'.
create function private.expense_worker_violation(p_payload jsonb)
returns text language plpgsql immutable set search_path = ''
as $function$
declare code text := p_payload->>'categoryCode'; description_value text := p_payload->>'description'; canonical text;
begin
  if p_payload->>'paymentSource' is distinct from 'till_cash' then return 'rejected:not_authorized'; end if;
  if not private.worker_expense_category_allowed(code) then return 'needs_attention:not_authorized'; end if;
  if code = 'other' then
    if left(description_value, 7) is distinct from 'Other: ' then return 'rejected:invalid_payload'; end if;
    canonical := private.worker_expense_canonical_description(code, substr(description_value, 8));
  else
    canonical := private.worker_expense_canonical_description(code, null);
  end if;
  if canonical is null or canonical is distinct from description_value then return 'rejected:invalid_payload'; end if;
  return null;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 3. Rotation preservation predicate
-- ---------------------------------------------------------------------------
-- Changed from the Sprint 10 version in exactly two places: preservation is
-- refused only when the requested membership is absent or still active
-- (previously: when any membership was active), and the existing-row
-- conversion uses the same rule. Everything else is the row-scoped definition.
create or replace function private.preserve_revoked_operation(p_envelope jsonb, p_expected_type text)
returns jsonb language plpgsql security invoker set search_path = ''
as $function$
declare p jsonb; actor uuid; shop uuid; op_id uuid; device uuid; historical public.shop_memberships; enrolled_at timestamptz;
  min_v integer; max_v integer; hash bytea; current_op public.operations; preserved bigint; requested_membership uuid;
begin
  perform set_config('avyl.operation_execute', '', true);
  p := private.parse_operation_envelope(p_envelope);
  actor := (select auth.uid());
  shop := (p->>'shop_id')::uuid; op_id := (p->>'operation_id')::uuid; device := (p->>'device_id')::uuid;
  requested_membership := nullif(p->>'actor_membership_id','')::uuid;
  if actor is null or (p->>'actor_id')::uuid is distinct from actor then raise exception 'not_authorized' using errcode = '42501'; end if;
  if exists(select 1 from public.shop_memberships m where m.shop_id = shop and m.user_id = actor and m.revoked_at is null)
     and (requested_membership is null
          or exists(select 1 from public.shop_memberships m where m.id = requested_membership and m.shop_id = shop and m.user_id = actor and m.revoked_at is null)) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select m.* into historical from public.shop_memberships m
    where m.shop_id = shop and m.user_id = actor and m.revoked_at is not null
      and (requested_membership is null or m.id = requested_membership)
    order by m.revoked_at desc, m.created_at desc, m.id desc limit 1 for share;
  if not found then raise exception 'not_authorized' using errcode = '42501'; end if;
  select t.min_payload_version, t.max_payload_version into min_v, max_v from public.operation_types t where t.code = p->>'operation_type';
  if not found or (p->>'payload_version')::integer not between min_v and max_v then raise exception 'not_authorized' using errcode = '42501'; end if;
  select d.first_seen_at into enrolled_at from public.device_actors d where d.shop_id = shop and d.device_id = device and d.actor_user_id = actor and d.membership_id = historical.id;
  if not found or enrolled_at > historical.revoked_at then raise exception 'not_authorized' using errcode = '42501'; end if;
  if not exists(select 1 from public.shop_sessions s where s.id = (p->>'session_id')::uuid and s.shop_id = shop) then raise exception 'not_authorized' using errcode = '42501'; end if;
  if p->>'operation_type' is distinct from p_expected_type then raise exception 'operation_type_mismatch' using errcode = '22023'; end if;
  hash := private.operation_semantic_hash(p);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('revoked_preservation:' || shop::text || ':' || actor::text, 0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(shop::text || ':' || op_id::text, 0));
  select o.* into current_op from public.operations o where o.shop_id = shop and o.operation_id = op_id for update;
  if found then
    if current_op.actor_user_id <> actor then raise exception 'not_authorized' using errcode = '42501'; end if;
    if current_op.state in ('accepted', 'rejected', 'needs_attention') then
      if current_op.semantic_hash = hash then perform set_config('avyl.operation_claim', '', true); return private.operation_result_json(shop, op_id, true); end if;
      perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
      insert into public.operation_conflicts(shop_id, operation_id, first_conflicting_hash, last_attempt_actor) values (shop, op_id, hash, actor)
      on conflict (shop_id, operation_id) do update set attempt_count = case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count + 1 else public.operation_conflicts.attempt_count end, last_attempt_at = clock_timestamp(), last_attempt_actor = excluded.last_attempt_actor;
      perform set_config('avyl.operation_claim', '', true); return jsonb_build_object('kind', 'conflict', 'operationId', op_id, 'code', 'operation_id_conflict');
    end if;
    if current_op.state = 'awaiting_dependencies' and current_op.result_code in ('dependencies_pending', 'session_unresolved') then
      if current_op.semantic_hash <> hash then
        perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
        insert into public.operation_conflicts(shop_id, operation_id, first_conflicting_hash, last_attempt_actor) values (shop, op_id, hash, actor)
        on conflict (shop_id, operation_id) do update set attempt_count = case when public.operation_conflicts.attempt_count < 2147483647 then public.operation_conflicts.attempt_count + 1 else public.operation_conflicts.attempt_count end, last_attempt_at = clock_timestamp(), last_attempt_actor = excluded.last_attempt_actor;
        perform set_config('avyl.operation_claim', '', true); return jsonb_build_object('kind', 'conflict', 'operationId', op_id, 'code', 'operation_id_conflict');
      end if;
      if not private.offline_operation_eligible(p->>'operation_type', (p->>'payload_version')::integer, p->'payload') then raise exception 'not_authorized' using errcode = '42501'; end if;
      if requested_membership is null and exists(select 1 from public.shop_memberships m where m.shop_id = shop and m.user_id = actor and m.revoked_at is null) then return private.operation_result_json(shop, op_id, true); end if;
      perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
      update public.operations set state = 'needs_attention', result_code = 'actor_membership_revoked', result_metadata = '{}', processed_at = clock_timestamp()
       where shop_id = shop and operation_id = op_id and state = 'awaiting_dependencies' and result_code in ('dependencies_pending', 'session_unresolved');
      perform set_config('avyl.operation_claim', '', true);
      if found then return private.operation_result_json(shop, op_id, false); end if;
      return private.operation_result_json(shop, op_id, true);
    end if;
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if not private.offline_operation_eligible(p->>'operation_type', (p->>'payload_version')::integer, p->'payload') then raise exception 'not_authorized' using errcode = '42501'; end if;
  select t.min_payload_version, t.max_payload_version into min_v, max_v from public.operation_types t where t.code = p->>'operation_type';
  if not found or (p->>'payload_version')::integer not between min_v and max_v then raise exception 'not_authorized' using errcode = '42501'; end if;
  select count(*) into preserved from public.operations o where o.shop_id = shop and o.actor_user_id = actor and o.result_code = 'actor_membership_revoked';
  if preserved >= private.revoked_preservation_limit() then raise exception 'not_authorized' using errcode = '42501'; end if;
  perform set_config('avyl.operation_claim', shop::text || ':' || op_id::text, true);
  perform set_config('avyl.revoked_operation_insert', shop::text || ':' || op_id::text, true);
  insert into public.operations(shop_id, operation_id, operation_type, payload_version, envelope_version, semantic_hash, hash_version, actor_user_id, actor_role, device_id, local_sequence, shop_session_id, client_created_at, timezone, client_app_version, state, result_code, result_metadata, processed_at)
  values (shop, op_id, p->>'operation_type', (p->>'payload_version')::integer, 1, hash, 1, actor, historical.role, device, (p->>'local_sequence')::bigint, (p->>'session_id')::uuid, (p->>'client_created_at')::timestamptz, p->>'timezone', p->>'client_app_version', 'needs_attention', 'actor_membership_revoked', '{}', clock_timestamp());
  perform set_config('avyl.revoked_operation_insert', '', true);
  insert into public.operation_payloads(shop_id, operation_id, payload) values (shop, op_id, p->'payload');
  insert into public.operation_dependencies(shop_id, operation_id, depends_on_operation_id) select shop, op_id, (value#>>'{}')::uuid from jsonb_array_elements(p->'dependencies') d(value);
  perform set_config('avyl.operation_claim', '', true);
  return private.operation_result_json(shop, op_id, false);
end;
$function$;
revoke all on function private.preserve_revoked_operation(jsonb, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Kernel: generic policy modes
-- ---------------------------------------------------------------------------
-- Same statements, in the same order, as the 20261026010000 definition for the
-- default policy. The only additions are guarded by the policy modes and are
-- inert for sale.create and every unlisted operation type.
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

  if (p->>'payload_version')::integer<min_v then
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
revoke all on function private.begin_operation(jsonb,text) from public,anon,authenticated,service_role;

-- ---------------------------------------------------------------------------
-- 5. expense_record: current authority, Worker v2 policy, v2 lane safety
-- ---------------------------------------------------------------------------
create or replace function public.expense_record(p_envelope jsonb) returns jsonb language plpgsql security definer set search_path='' as $function$
declare started jsonb; env jsonb; p jsonb; op public.operations; shop uuid; oid uuid; actor uuid; sid uuid; expense_id uuid; purchase uuid; amount bigint; category text; source text; description_value text; s public.shop_sessions; cash_basis record; movement_net numeric; proposed_movement_net numeric; projected_cash numeric; conflict_name text; acting_role public.shop_role; violation text;
begin
 started:=private.begin_operation(p_envelope,'expense.record'); if started->>'kind'<>'execute' then return started; end if;
 env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; oid:=(started->>'operationId')::uuid; actor:=auth.uid();
 select * into op from public.operations o where o.shop_id=shop and o.operation_id=oid;
 -- Authority is the CURRENT active membership; operations.actor_role is an audit snapshot only.
 select m.role into acting_role from public.shop_memberships m where m.shop_id=shop and m.user_id=actor and m.revoked_at is null for share;
 if not found or acting_role not in ('owner'::public.shop_role,'worker'::public.shop_role) then return private.finish_operation(shop,oid,'rejected','not_authorized','{}'::jsonb); end if;
 if op.payload_version=1 and acting_role='worker'::public.shop_role then return private.finish_operation(shop,oid,'rejected','not_authorized','{}'::jsonb); end if;
 p:=env->'payload';
 if op.payload_version=2 then
  if not private.expense_payload_v2_valid(p) then return private.finish_operation(shop,oid,'rejected','invalid_payload','{}'::jsonb); end if;
  if acting_role='worker'::public.shop_role then
   violation:=private.expense_worker_violation(p);
   if violation is not null then return private.finish_operation(shop,oid,split_part(violation,':',1),split_part(violation,':',2),'{}'::jsonb); end if;
  end if;
 elsif not private.cash_payload_valid(p,'expense.record') then return private.finish_operation(shop,oid,'rejected','invalid_payload','{}'::jsonb); end if;
 sid:=op.shop_session_id; expense_id:=(p->>'expenseId')::uuid; category:=p->>'categoryCode'; source:=p->>'paymentSource'; amount:=(p->>'amountCents')::bigint;
 description_value:=regexp_replace(btrim(p->>'description'),'[[:space:]]+',' ','g'); purchase:=nullif(p->>'purchaseId','')::uuid;
 if source='till_cash' then
  select * into s from public.shop_sessions x where x.id=sid and x.shop_id=shop for update;
 else
  select * into s from public.shop_sessions x where x.id=sid and x.shop_id=shop for share;
 end if;
 if not found then
  if op.payload_version=2 then return private.finish_operation(shop,oid,'needs_attention','session_unresolved','{}'::jsonb); end if;
  return private.finish_operation(shop,oid,'awaiting_dependencies','session_unresolved','{}'::jsonb);
 end if;
 if op.payload_version=2 and s.state<>'active' then return private.finish_operation(shop,oid,'needs_attention','session_not_active','{}'::jsonb); end if;
 if s.state not in ('active','closing') then return private.finish_operation(shop,oid,'needs_attention','session_not_active','{}'::jsonb); end if;
 if s.state='closing' and exists(select 1 from public.cash_counts c where c.shop_id=shop and c.shop_session_id=sid and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h where h.session_id=sid and h.to_state='closing')) then return private.finish_operation(shop,oid,'needs_attention','session_cash_counted','{}'::jsonb); end if;
 if source='till_cash' then
  select * into cash_basis from private.cash_session_basis(shop,sid);
  -- Separate statement after FOR UPDATE: the waiter sees the prior commit under READ COMMITTED.
  select coalesce(sum(m.delta_cents::numeric),0) into movement_net from public.cash_movements m where m.shop_id=shop and m.shop_session_id=sid;
  proposed_movement_net:=movement_net-amount::numeric;
  projected_cash:=coalesce(cash_basis.basis_cents::numeric,0)+proposed_movement_net;
  if not private.cash_movement_net_in_bigint_range(movement_net,proposed_movement_net)
    or projected_cash not between -9223372036854775808::numeric and 9223372036854775807::numeric then
   -- A canonical v2 till-cash attempt is a plausible physical removal: Needs Attention.
   if op.payload_version=2 then return private.finish_operation(shop,oid,'needs_attention','amount_out_of_range','{}'::jsonb); end if;
   return private.finish_operation(shop,oid,'rejected','amount_out_of_range','{}'::jsonb);
  end if;
 end if;
 if purchase is not null and not exists(select 1 from public.purchases x where x.shop_id=shop and x.id=purchase) then return private.finish_operation(shop,oid,'rejected','purchase_not_found','{}'::jsonb); end if;
 if exists(select 1 from public.expenses e where e.shop_id=shop and e.id=expense_id) then return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb); end if;
 perform set_config('avyl.cash_write',shop::text||':'||oid::text,true);
 begin
  insert into public.expenses(id,shop_id,operation_id,shop_session_id,actor_user_id,category_code,description,amount_cents,payment_source,purchase_id)
   values(expense_id,shop,oid,sid,actor,category,description_value,amount,source,purchase);
  if source='till_cash' then insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,expense_id)
   values(shop,oid,sid,actor,'cash_expense',amount,'out',expense_id); end if;
 exception when unique_violation then get stacked diagnostics conflict_name=constraint_name;
  if conflict_name='expenses_one_purchase_payment_uidx' then return private.finish_operation(shop,oid,'rejected','purchase_already_paid','{}'::jsonb);
  elsif conflict_name='expenses_pkey' then return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb); else raise; end if;
 end;
 return private.finish_operation(shop,oid,'accepted','expense_recorded',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','expense','id',expense_id))));
end $function$;
revoke all on function public.expense_record(jsonb) from public,anon;
grant execute on function public.expense_record(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Read privacy
-- ---------------------------------------------------------------------------
-- Expense detail is Owner-only (or service_role). Workers receive zero rows.
create or replace function private.read_expense_view() returns setof private._expense_view
language sql stable security definer set search_path='' as $function$
 select v from private._expense_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and m.role='owner'::public.shop_role)
$function$;

-- Sibling actor-bearing views: Owner sees the shop; a Worker sees only own rows.
create or replace function private.read_cash_movement_view() returns setof private._cash_movement_view
language sql stable security definer set search_path='' as $function$
 select v from private._cash_movement_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and (m.role='owner'::public.shop_role or v.actor_user_id=auth.uid()))
$function$;
create or replace function private.read_cash_count_view() returns setof private._cash_count_view
language sql stable security definer set search_path='' as $function$
 select v from private._cash_count_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and (m.role='owner'::public.shop_role or v.actor_user_id=auth.uid()))
$function$;
create or replace function private.read_bank_deposit_view() returns setof private._bank_deposit_view
language sql stable security definer set search_path='' as $function$
 select v from private._bank_deposit_view v where
  auth.role()='service_role' or exists
   (select 1 from public.shop_memberships m where m.shop_id=v.shop_id and m.user_id=auth.uid() and m.revoked_at is null
    and (m.role='owner'::public.shop_role or v.actor_user_id=auth.uid()))
$function$;

drop policy if exists expenses_member_read on public.expenses;
create policy expenses_owner_read on public.expenses for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=expenses.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null and m.role='owner'::public.shop_role));

-- The worker snapshot exposes only shop-level movement operation IDs. Reading
-- them through the (now actor-scoped) cash_movement_view would hide another
-- Worker's accepted movement and double count it, so it reads the movement
-- table directly inside this definer function after the membership check.
create or replace function public.worker_sync_snapshot(
  p_shop_id uuid,
  p_relevant_session_ids uuid[] default '{}',
  p_relevant_operation_ids uuid[] default '{}',
  p_relevant_product_ids uuid[] default '{}'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare snapshot jsonb;
begin
  if p_shop_id is null
     or (select auth.uid()) is null
     or not exists (
       select 1 from public.shop_memberships m
       where m.shop_id=p_shop_id and m.user_id=(select auth.uid())
         and m.revoked_at is null and m.role in ('owner'::public.shop_role,'worker'::public.shop_role)
     ) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  if coalesce(cardinality(p_relevant_session_ids),0)>256
     or coalesce(cardinality(p_relevant_operation_ids),0)>4096
     or coalesce(cardinality(p_relevant_product_ids),0)>512 then
    raise exception 'worker_snapshot_scope_too_large' using errcode='22023';
  end if;
  if (select count(*) from public.shop_catalogue_current c where c.shop_id=p_shop_id and c.is_active)>2048
     or (select count(*) from public.inventory_balance_view b where b.shop_id=p_shop_id)>10000
     or (select count(*) from public.shop_sessions s where s.shop_id=p_shop_id and (s.state='active' or s.id=any(coalesce(p_relevant_session_ids,'{}'::uuid[]))))>257
     or (select count(distinct m.operation_id) from public.inventory_movement_view m where m.shop_id=p_shop_id and m.operation_id=any(coalesce(p_relevant_operation_ids,'{}'::uuid[])))>4096
     or (select count(distinct m.operation_id) from public.cash_movements m where m.shop_id=p_shop_id and m.operation_id=any(coalesce(p_relevant_operation_ids,'{}'::uuid[])))>4096 then
    raise exception 'worker_snapshot_response_too_large' using errcode='22023';
  end if;

  select jsonb_build_object(
    'shop_id',p_shop_id,
    'catalogue',coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id',c.product_id,'shop_id',c.shop_id,'name',c.name,'kind',c.kind,
        'unit_code',c.unit_code,'unit_max_decimals',c.unit_max_decimals,
        'pricing_mode',c.pricing_mode,'is_active',c.is_active,'price_id',c.price_id,
        'price_cents',c.price_cents,'price_effective_from',c.price_effective_from,
        'updated_at',c.updated_at
      ) order by c.product_id)
      from public.shop_catalogue_current c where c.shop_id=p_shop_id and c.is_active
    ),'[]'::jsonb),
    'projection_product_references',coalesce((
      select jsonb_agg(jsonb_build_object('product_id',p.id,'shop_id',p.shop_id,'product_kind',p.kind) order by p.id)
      from public.products p where p.shop_id=p_shop_id and p.id=any(coalesce(p_relevant_product_ids,'{}'::uuid[]))
    ),'[]'::jsonb),
    'sessions',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',s.id,'shop_id',s.shop_id,'state',s.state,'business_date',s.business_date,
        'opened_at',s.opened_at,'created_at',s.created_at
      ) order by s.id)
      from public.shop_sessions s
      where s.shop_id=p_shop_id and (s.state='active' or s.id=any(coalesce(p_relevant_session_ids,'{}'::uuid[])))
    ),'[]'::jsonb),
    'inventory',jsonb_build_object(
      'balances',coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_id',b.product_id,'shop_id',b.shop_id,
          'expected_quantity_thousandths',b.expected_quantity_thousandths,
          'is_active',b.is_active,'is_sellable',b.is_sellable,'unit_code',b.unit_code
        ) order by b.product_id)
        from public.inventory_balance_view b where b.shop_id=p_shop_id
      ),'[]'::jsonb),
      'movements',coalesce((
        select jsonb_agg(jsonb_build_object('shop_id',m.shop_id,'operation_id',m.operation_id) order by m.operation_id)
        from (select distinct shop_id,operation_id from public.inventory_movement_view where shop_id=p_shop_id and operation_id=any(coalesce(p_relevant_operation_ids,'{}'::uuid[]))) m
      ),'[]'::jsonb)
    ),
    'cash',jsonb_build_object(
      'position',(select jsonb_build_object(
        'shop_id',p.shop_id,'shop_session_id',p.shop_session_id,'state',p.state,
        'expected_cash_cents',p.expected_cash_cents,'basis_cents',p.basis_cents,
        'movement_net_cents',p.movement_net_cents
      ) from public.cash_position_view p where p.shop_id=p_shop_id and p.state='active'),
      'movements',coalesce((
        select jsonb_agg(jsonb_build_object('shop_id',m.shop_id,'operation_id',m.operation_id) order by m.operation_id)
        from (select distinct shop_id,operation_id from public.cash_movements where shop_id=p_shop_id and operation_id=any(coalesce(p_relevant_operation_ids,'{}'::uuid[]))) m
      ),'[]'::jsonb)
    )
  ) into snapshot;
  return snapshot;
end
$function$;
revoke all on function public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[]) from public,anon,service_role;
grant execute on function public.worker_sync_snapshot(uuid,uuid[],uuid[],uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Owner attention reader: "submitted expense attempt not recorded"
-- ---------------------------------------------------------------------------
-- Read-only and never a ledger. A row qualifies only when the stored submitted
-- payload is a canonical Expense v2 till-cash attempt with empty dependencies
-- and the operation ended Needs Attention with a zero-effect reason. Malformed
-- direct RPC payloads and every REJECTED outcome are excluded from the
-- amount-bearing list.
create function private.owner_expense_attention_rows(p_shop_id uuid)
returns table(operation_id uuid, shop_session_id uuid, received_at timestamptz, processed_at timestamptz,
  client_created_at timestamptz, result_code text, amount_cents text, category_code text, business_date date)
language sql stable security definer set search_path = ''
as $function$
  select o.operation_id, o.shop_session_id, o.received_at, o.processed_at, o.client_created_at, o.result_code,
         pl.payload->>'amountCents', pl.payload->>'categoryCode', s.business_date
    from public.operations o
    join public.operation_payloads pl on pl.shop_id = o.shop_id and pl.operation_id = o.operation_id
    left join public.shop_sessions s on s.shop_id = o.shop_id and s.id = o.shop_session_id
   where o.shop_id = p_shop_id
     and o.operation_type = 'expense.record' and o.payload_version = 2
     and o.state = 'needs_attention'
     and o.result_code in ('session_not_active', 'session_unresolved', 'actor_membership_revoked', 'not_authorized', 'amount_out_of_range')
     and private.expense_payload_v2_valid(pl.payload)
     and pl.payload->>'paymentSource' = 'till_cash'
     and not exists(select 1 from public.operation_dependencies d where d.shop_id = o.shop_id and d.operation_id = o.operation_id)
     and not exists(select 1 from public.expenses e where e.shop_id = o.shop_id and e.operation_id = o.operation_id)
$function$;
revoke all on function private.owner_expense_attention_rows(uuid) from public, anon, authenticated, service_role;

create function public.list_owner_expense_attention(
  p_shop_id uuid,
  p_limit integer default 50,
  p_after_received_at timestamptz default null,
  p_after_operation_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = ''
as $function$
declare page_size integer := least(greatest(coalesce(p_limit, 50), 1), 100); caller uuid := (select auth.uid()); allowed boolean; total bigint; rows_json jsonb; fetched integer; cursor_row record;
begin
  allowed := auth.role() = 'service_role' or (caller is not null and p_shop_id is not null and exists(
    select 1 from public.shop_memberships m where m.shop_id = p_shop_id and m.user_id = caller and m.revoked_at is null and m.role = 'owner'::public.shop_role));
  if not allowed then
    return jsonb_build_object('rows', '[]'::jsonb, 'hasMore', false, 'totalCount', '0', 'nextCursor', null);
  end if;
  if (p_after_received_at is null) <> (p_after_operation_id is null) then raise exception 'invalid_cursor' using errcode = '22023'; end if;
  select count(*) into total from private.owner_expense_attention_rows(p_shop_id);
  with page as (
    select r.* from private.owner_expense_attention_rows(p_shop_id) r
     where p_after_received_at is null or (r.received_at, r.operation_id) < (p_after_received_at, p_after_operation_id)
     order by r.received_at desc, r.operation_id desc limit page_size + 1
  ), shown as (select * from page order by received_at desc, operation_id desc limit page_size)
  select coalesce(jsonb_agg(jsonb_build_object(
      'operationId', s.operation_id, 'amountCents', s.amount_cents, 'categoryCode', s.category_code,
      'categoryLabel', c.label, 'sessionId', s.shop_session_id, 'businessDate', s.business_date,
      'state', 'needs_attention', 'resultCode', s.result_code, 'clientCreatedAt', s.client_created_at,
      'receivedAt', s.received_at, 'processedAt', s.processed_at) order by s.received_at desc, s.operation_id desc), '[]'::jsonb),
    (select count(*) from page)
    into rows_json, fetched
    from shown s join public.expense_categories c on c.code = s.category_code;
  select r.received_at, r.operation_id into cursor_row from (
    select x.received_at, x.operation_id from private.owner_expense_attention_rows(p_shop_id) x
     where p_after_received_at is null or (x.received_at, x.operation_id) < (p_after_received_at, p_after_operation_id)
     order by x.received_at desc, x.operation_id desc limit page_size) r
    order by r.received_at asc, r.operation_id asc limit 1;
  return jsonb_build_object('rows', rows_json, 'hasMore', fetched > page_size, 'totalCount', total::text,
    'nextCursor', case when fetched > page_size then jsonb_build_object('receivedAt', cursor_row.received_at, 'operationId', cursor_row.operation_id) end);
end;
$function$;
revoke all on function public.list_owner_expense_attention(uuid, integer, timestamptz, uuid) from public, anon;
grant execute on function public.list_owner_expense_attention(uuid, integer, timestamptz, uuid) to authenticated, service_role;

revoke all on function private.operation_execution_policy(text, integer), private.run_operation_gate(text, public.shop_role),
  private.operation_origin_membership(uuid, uuid, timestamptz), private.worker_expense_category_allowed(text),
  private.worker_expense_fixed_label(text), private.normalize_expense_note(text), private.contains_control_or_format(text),
  private.worker_expense_note_valid(text), private.worker_expense_canonical_description(text, text),
  private.expense_worker_violation(jsonb) from public, anon, authenticated, service_role;

commit;
