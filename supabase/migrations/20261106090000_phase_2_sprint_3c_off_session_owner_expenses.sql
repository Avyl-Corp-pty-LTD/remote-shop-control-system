begin;

-- Sprint 3C adds one online Owner expense operation with no trading session.
-- The preflight pins this migration to the accepted Sprint 3B source boundary.
do $preflight$
begin
  if current_setting('server_version_num')::integer / 10000 <> 17
     or (select max(version) from supabase_migrations.schema_migrations) <> '20261106080000'
     or exists(select 1 from supabase_migrations.schema_migrations where version > '20261106080000')
     or exists(select 1 from (values
       ('20261106010000','phase_2_sprint_2_profitability'),
       ('20261106015000','phase_2_c1c7_manifest_repin_after_sprint_1c'),
       ('20261106020000','phase_2_sprint_3a_financial_readers'),
       ('20261106030000','phase_2_sprint_3a_ck19_capability_alignment'),
       ('20261106040000','phase_2_refund_consumer_registry_completion'),
       ('20261106050000','phase_2_sprint_3b_cash_quality_precedence'),
       ('20261106060000','phase_2_sprint_3b_owner_operating_expenses'),
       ('20261106070000','phase_2_sprint_3b_owner_expense_payload_categories'),
       ('20261106080000','phase_2_sprint_3b_c1c7_expense_validator_repin')
     ) required(version,name)
     left join supabase_migrations.schema_migrations applied using(version)
     where applied.version is null or applied.name is distinct from required.name)
     or exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='public.operations'::regclass
       and c.conname='operations_session_binding_check')
     or not (select a.attnotnull from pg_catalog.pg_attribute a where a.attrelid='public.expenses'::regclass
       and a.attname='shop_session_id' and a.attnum>0 and not a.attisdropped)
     or exists(select 1 from public.operations o where o.shop_session_id is null and not (
       (o.operation_type='sale.create' and o.payload_version=3 and o.state='reserved'
         and o.device_id is null and o.local_sequence is null and o.reservation_membership_id is not null
         and o.reservation_request_id is not null and o.reservation_expires_at is not null
         and o.actor_role='worker'::public.shop_role)
       or (o.operation_type='sale.create' and o.payload_version=3 and o.state='rejected'
         and o.result_code in ('client_abandoned','reservation_expired') and o.device_id is null
         and o.local_sequence is null and o.reservation_membership_id is not null
         and o.reservation_request_id is not null and o.actor_role='worker'::public.shop_role)))
     or exists(select 1 from public.operation_types where code='owner.expense.record_off_session')
     or not rcss_resolution.resolution_boundary_intact()
     or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'sprint_3c_off_session_precondition_failed' using errcode='P0001';
  end if;
end
$preflight$;

insert into public.operation_types(code,min_payload_version,max_payload_version)
values ('owner.expense.record_off_session',1,1);

-- Accepted Sprint 3B expenses receive their existing session date. The trigger
-- below owns the value for all future expense inserts.
alter table public.expenses add column business_date date;
do $expense_date_backfill_guard$
begin
  if (select count(*) from pg_catalog.pg_trigger t where t.tgrelid='public.expenses'::regclass
      and t.tgname in ('expenses_guard','expenses_immutable') and t.tgenabled='O')<>2 then
    raise exception 'sprint_3c_expense_backfill_trigger_precondition_failed' using errcode='P0001';
  end if;
  alter table public.expenses disable trigger expenses_guard;
  alter table public.expenses disable trigger expenses_immutable;
end
$expense_date_backfill_guard$;
update public.expenses e
set business_date=s.business_date
from public.shop_sessions s
where s.shop_id=e.shop_id and s.id=e.shop_session_id;
alter table public.expenses enable trigger expenses_immutable;
alter table public.expenses enable trigger expenses_guard;
do $business_date_backfill$
begin
  if exists(select 1 from public.expenses where business_date is null) then
    raise exception 'sprint_3c_expense_business_date_backfill_failed' using errcode='23514';
  end if;
end
$business_date_backfill$;
alter table public.expenses alter column business_date set not null;
do $expense_session_nullable$
begin
  if not (select a.attnotnull from pg_catalog.pg_attribute a
    where a.attrelid='public.expenses'::regclass and a.attname='shop_session_id' and a.attnum>0 and not a.attisdropped) then
    raise exception 'sprint_3c_expense_session_nullability_precondition_failed' using errcode='P0001';
  end if;
  alter table public.expenses alter column shop_session_id drop not null;
end
$expense_session_nullable$;

-- A null session is valid only for the new expense operation, plus the
-- pre-existing sessionless credit-sale reservation lifecycle. Its exact
-- state/shape remains constrained by operations_reservation_shape.
alter table public.operations add constraint operations_session_binding_check check (
  shop_session_id is not null
  or (
    operation_type='owner.expense.record_off_session'
    and payload_version=1
    and actor_role='owner'::public.shop_role
    and state in ('claimed','accepted','rejected','needs_attention')
  )
  or (
    operation_type='sale.create' and payload_version=3
    and state in ('reserved','rejected')
    and local_sequence is null and device_id is null
    and reservation_membership_id is not null
    and reservation_request_id is not null
    and reservation_expires_at is not null
    and actor_role='worker'::public.shop_role
    and ((state='reserved' and result_code is null and processed_at is null)
      or (state='rejected' and result_code in ('client_abandoned','reservation_expired')))
  )
);

-- The existing state-shape constraint also requires every ordinary operation
-- to have a session. Preserve both reservation branches and add one narrow
-- Owner expense branch with device/local-sequence provenance intact.
do $reservation_shape_precondition$
declare definition text;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into definition from pg_catalog.pg_constraint c
    where c.conrelid='public.operations'::regclass and c.conname='operations_reservation_shape';
  if definition is null or pg_catalog.strpos(definition,'shop_session_id IS NOT NULL')=0
     or pg_catalog.strpos(definition,'reservation_expired')=0
     or pg_catalog.strpos(definition,'actor_role = ''worker''')=0 then
    raise exception 'sprint_3c_reservation_shape_precondition_failed' using errcode='P0001';
  end if;
  alter table public.operations drop constraint operations_reservation_shape;
  alter table public.operations add constraint operations_reservation_shape check (
    (state='reserved' and device_id is null and local_sequence is null and shop_session_id is null
      and reservation_membership_id is not null and reservation_request_id is not null
      and reservation_expires_at is not null and actor_role='worker'::public.shop_role)
    or (state='rejected' and result_code in ('client_abandoned','reservation_expired')
      and device_id is null and local_sequence is null and shop_session_id is null
      and reservation_membership_id is not null and reservation_request_id is not null
      and actor_role='worker'::public.shop_role)
    or (state<>'reserved' and device_id is not null and local_sequence is not null and shop_session_id is not null)
    or (operation_type='owner.expense.record_off_session' and actor_role='owner'::public.shop_role
      and state in ('claimed','accepted','rejected','needs_attention') and device_id is not null
      and local_sequence is not null and shop_session_id is null)
  );
end
$reservation_shape_precondition$;

-- Match shop, operation and actor even when the optional session FK is null.
alter table public.operations add constraint operations_shop_operation_actor_key
  unique(shop_id,operation_id,actor_user_id);
alter table public.expenses add constraint expenses_operation_actor_fk
  foreign key(shop_id,operation_id,actor_user_id)
  references public.operations(shop_id,operation_id,actor_user_id) on delete restrict;

-- Keep the legacy session composite FK in place for session-bound rows. The
-- additional operation+actor FK above preserves provenance for sessionless rows.

create or replace function private.operation_execution_policy(p_operation_type text,p_payload_version integer)
returns jsonb language sql immutable set search_path=''
as $function$
  select case
    when p_operation_type='owner.expense.record_off_session' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty',
        'missingSession','not_applicable','gate','owner_off_session_expense_v1')
    when p_operation_type in ('resolution.verify','resolution.acknowledge','resolution.withdraw','recovery.claim_submit') and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type in ('sale.refund.authorize','sale.refund.attempt_start','sale.refund.attempt_report',
      'sale.refund.finalize','sale.refund.cancel') and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type='expense.record' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','checked_when_present','dependencies','allow_wait','missingSession','await','gate','expense_worker_v1')
    when p_operation_type='expense.record' and p_payload_version=2 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type='purchase.record_emergency' and p_payload_version=2 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type='purchase.receive' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type='sale.correct' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    else jsonb_build_object('membershipProvenance','unchecked','dependencies','allow_wait','missingSession','await','gate',null)
  end
$function$;
revoke all on function private.operation_execution_policy(text,integer) from public,anon,authenticated,service_role;

create or replace function private.run_operation_gate(p_gate text,p_current_role public.shop_role)
returns text language sql immutable set search_path=''
as $function$
  select case
    when p_gate='expense_worker_v1' and p_current_role='worker'::public.shop_role then 'not_authorized'
    when p_gate='owner_off_session_expense_v1' and p_current_role<>'owner'::public.shop_role then 'not_authorized'
  end
$function$;
revoke all on function private.run_operation_gate(text,public.shop_role) from public,anon,authenticated,service_role;

-- The canonical envelope accepts a JSON null session only for this registered
-- operation. The semantic hash continues to include sessionId:null.
do $parse_envelope$
declare source text; old_type_check text; new_type_check text; old_uuid_list text; new_uuid_list text;
  old_required text; new_required text; old_membership_anchor text; new_session_rules text;
begin
  source:=pg_catalog.pg_get_functiondef('private.parse_operation_envelope(jsonb)'::regprocedure);
  old_type_check:=$old$jsonb_typeof(p_envelope->'shopSessionId') is distinct from 'string'$old$;
  new_type_check:=$new$(p_envelope ? 'shopSessionId' and jsonb_typeof(p_envelope->'shopSessionId') not in ('string','null'))$new$;
  old_uuid_list:=$old$'deviceId','shopSessionId']$old$;
  new_uuid_list:=$new$'deviceId']$new$;
  old_required:=$old$array['envelopeVersion','operationId','operationType','payloadVersion','shopId','actorId','deviceId','localSequence','shopSessionId','clientCreatedAt','timezone','dependencyIds','payload']) required(key)$old$;
  new_required:=$new$array['envelopeVersion','operationId','operationType','payloadVersion','shopId','actorId','deviceId','localSequence','shopSessionId','clientCreatedAt','timezone','dependencyIds','payload']) required(key)$new$;
  old_membership_anchor:=$old$if p_envelope ? 'actorMembershipId' and coalesce(p_envelope->>'actorMembershipId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then raise exception 'invalid_envelope' using errcode='22023'; end if;$old$;
  new_session_rules:=$new$if p_envelope ? 'shopSessionId' and jsonb_typeof(p_envelope->'shopSessionId')='string' then
    if coalesce(p_envelope->>'shopSessionId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      raise exception 'invalid_envelope' using errcode='22023';
    end if;
  elsif p_envelope->'shopSessionId'='null'::jsonb then
    if not (p_envelope->>'operationType'='owner.expense.record_off_session' and p_envelope->>'payloadVersion'='1') then
      raise exception 'invalid_envelope' using errcode='22023';
    end if;
  else
    raise exception 'invalid_envelope' using errcode='22023';
  end if;
  if p_envelope ? 'actorMembershipId' and coalesce(p_envelope->>'actorMembershipId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then raise exception 'invalid_envelope' using errcode='22023'; end if;$new$;
  if pg_catalog.strpos(source,old_type_check)=0
     or pg_catalog.strpos(source,old_uuid_list)=0
     or pg_catalog.strpos(source,old_required)=0
     or pg_catalog.strpos(source,old_membership_anchor)=0 then
    raise exception 'sprint_3c_envelope_anchor_failed' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,old_type_check,new_type_check);
  source:=pg_catalog.replace(source,old_uuid_list,new_uuid_list);
  source:=pg_catalog.replace(source,old_required,new_required);
  source:=pg_catalog.replace(source,old_membership_anchor,new_session_rules);
  if pg_catalog.strpos(source,'shopSessionId')=0 or pg_catalog.strpos(source,'[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}')=0
     or pg_catalog.strpos(source,'operationType''=''owner.expense.record_off_session')=0 then
    raise exception 'sprint_3c_envelope_session_validation_postcondition_failed' using errcode='P0001';
  end if;
  execute source;
end
$parse_envelope$;

-- The execution policy requires an empty dependency list. Only this policy's
-- explicit sessionless operation skips session lookup; all other require-empty
-- operations retain the existing missing-session result path.
do $begin_operation$
declare source text; old_condition text; new_condition text;
begin
  source:=pg_catalog.pg_get_functiondef('private.begin_operation(jsonb,text)'::regprocedure);
  old_condition:=$old$if not exists(select 1 from public.shop_sessions s where s.id=(p->>'session_id')::uuid and s.shop_id=(p->>'shop_id')::uuid) then$old$;
  new_condition:=$new$if p->'session_id' is distinct from 'null'::jsonb
       and not exists(select 1 from public.shop_sessions s where s.id=(p->>'session_id')::uuid and s.shop_id=(p->>'shop_id')::uuid) then$new$;
  if pg_catalog.strpos(source,old_condition)=0 then
    raise exception 'sprint_3c_begin_operation_anchor_failed' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,old_condition,new_condition);
  execute source;
end
$begin_operation$;

-- A sessionless operation remains an ordinary terminal canonical operation:
-- it still requires its immutable payload and can never be accepted without a
-- real session except for the specifically registered Owner expense type.
do $operation_commit$
declare source text; old_condition text; new_condition text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_operation_commit(uuid,uuid)'::regprocedure);
  old_condition:=$old$if op.state = 'accepted' and not exists ($old$;
  new_condition:=$new$if op.state = 'accepted' and op.operation_type<>'owner.expense.record_off_session' and not exists ($new$;
  if pg_catalog.strpos(source,old_condition)=0 then
    raise exception 'sprint_3c_operation_commit_anchor_failed' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,old_condition,new_condition);
  execute source;
end
$operation_commit$;

-- Use the existing expense payload validator and online writer. The new
-- operation type is never offline eligible (the registry default remains false).
do $canonical_expense_writer$
declare source text; old_decl text; new_decl text; old_begin text; new_begin text; old_insert text; new_insert text;
begin
  source:=pg_catalog.pg_get_functiondef('public.expense_record(jsonb)'::regprocedure);
  old_decl:=$old$declare started jsonb; env jsonb; p jsonb; op public.operations; shop uuid; oid uuid; actor uuid; sid uuid; expense_id uuid; purchase uuid; amount bigint; category text; source text; description_value text; s public.shop_sessions; cash_basis record; movement_net numeric; proposed_movement_net numeric; projected_cash numeric; conflict_name text; acting_role public.shop_role; violation text;$old$;
  new_decl:=$new$declare started jsonb; env jsonb; p jsonb; op public.operations; shop uuid; oid uuid; actor uuid; sid uuid; expense_id uuid; purchase uuid; amount bigint; category text; source text; description_value text; s public.shop_sessions; cash_basis record; movement_net numeric; proposed_movement_net numeric; projected_cash numeric; conflict_name text; acting_role public.shop_role; violation text; current_membership uuid;$new$;
  old_begin:=$old$started:=private.begin_operation(p_envelope,'expense.record');$old$;
  new_begin:=$new$if p_envelope->>'operationType'='owner.expense.record_off_session' then
  if auth.role() is distinct from 'authenticated' or auth.uid() is null
     or p_envelope->>'actorId' is distinct from auth.uid()::text then
   raise exception 'not_authorized' using errcode='42501';
  end if;
  select m.id,m.role into current_membership,acting_role from public.shop_memberships m
   where m.shop_id=(p_envelope->>'shopId')::uuid and m.user_id=auth.uid() and m.revoked_at is null for share;
  if not found or acting_role is distinct from 'owner'::public.shop_role
     or p_envelope->>'actorMembershipId' is distinct from current_membership::text then
   raise exception 'not_authorized' using errcode='42501';
  end if;
 end if;
 started:=private.begin_operation(p_envelope,
  case when p_envelope->>'operationType'='owner.expense.record_off_session'
    then 'owner.expense.record_off_session' else 'expense.record' end);$new$;
  old_insert:=$old$description_value:=regexp_replace(btrim(p->>'description'),'[[:space:]]+',' ','g'); purchase:=nullif(p->>'purchaseId','')::uuid;$old$;
  new_insert:=$new$description_value:=regexp_replace(btrim(p->>'description'),'[[:space:]]+',' ','g'); purchase:=nullif(p->>'purchaseId','')::uuid;
 if op.operation_type='owner.expense.record_off_session' then
  if auth.role() is distinct from 'authenticated' or acting_role is distinct from 'owner'::public.shop_role
     or op.actor_role is distinct from 'owner'::public.shop_role then
   return private.finish_operation(shop,oid,'rejected','not_authorized','{}'::jsonb);
  end if;
  if op.shop_session_id is not null or jsonb_array_length(env->'dependencies')<>0
     or source is distinct from 'non_till' or purchase is not null
     or not private.cash_payload_valid(p,'expense.record')
     or not exists(select 1 from public.expense_categories c where c.code=category
       and c.is_operating_expense and not c.requires_purchase) then
   return private.finish_operation(shop,oid,'rejected','invalid_payload','{}'::jsonb);
  end if;
  if exists(select 1 from public.expenses e where e.shop_id=shop and e.id=expense_id) then
   return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb);
  end if;
  perform set_config('avyl.cash_write',shop::text||':'||oid::text,true);
  begin
   insert into public.expenses(id,shop_id,operation_id,shop_session_id,actor_user_id,category_code,
     description,amount_cents,payment_source,purchase_id)
   values(expense_id,shop,oid,null,actor,category,description_value,amount,source,null);
  exception when unique_violation then
   get stacked diagnostics conflict_name=constraint_name;
   if conflict_name='expenses_pkey' then
    return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb);
   end if;
   raise;
  end;
  return private.finish_operation(shop,oid,'accepted','expense_recorded',
    jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','expense','id',expense_id))));
 end if;$new$;
  if pg_catalog.strpos(source,old_decl)=0 or pg_catalog.strpos(source,old_begin)=0 or pg_catalog.strpos(source,old_insert)=0 then
    raise exception 'sprint_3c_expense_writer_anchor_failed' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,old_decl,new_decl);
  source:=pg_catalog.replace(source,old_begin,new_begin);
  source:=pg_catalog.replace(source,old_insert,new_insert);
  execute source;
  if pg_catalog.strpos(pg_catalog.pg_get_functiondef('public.expense_record(jsonb)'::regprocedure),
      'owner.expense.record_off_session')=0 then
    raise exception 'sprint_3c_expense_writer_postcondition_failed' using errcode='P0001';
  end if;
end
$canonical_expense_writer$;

-- Current Owner check is repeated here and in begin_operation. This wrapper is
-- the only public route for the new operation and rejects revoked Owner replay.
create function public.owner_record_off_session_expense_v1(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare parsed jsonb; shop uuid; actor uuid; payload jsonb; role_now public.shop_role; result jsonb;
  expense_id uuid; expense_date date; expense_recorded_at timestamptz;
begin
  actor:=auth.uid();
  if auth.role() is distinct from 'authenticated' or actor is null
     or jsonb_typeof(p_envelope)<>'object'
     or p_envelope->>'operationType'<>'owner.expense.record_off_session'
     or p_envelope->>'payloadVersion'<>'1'
     or jsonb_typeof(p_envelope->'shopSessionId')<>'null'
     or jsonb_typeof(p_envelope->'dependencyIds')<>'array'
     or jsonb_array_length(p_envelope->'dependencyIds')<>0 then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  shop:=(p_envelope->>'shopId')::uuid;
  select m.role into role_now from public.shop_memberships m
    where m.shop_id=shop and m.user_id=actor and m.revoked_at is null for share;
  if not found or role_now<>'owner'::public.shop_role then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  parsed:=private.parse_operation_envelope(p_envelope);
  shop:=(parsed->>'shop_id')::uuid;
  payload:=parsed->'payload';
  if (parsed->>'actor_id')::uuid is distinct from actor
     or nullif(p_envelope->>'actorMembershipId','') is null
     or not private.cash_payload_valid(payload,'expense.record')
     or payload->>'paymentSource'<>'non_till'
     or payload ? 'purchaseId'
     or not exists(select 1 from public.expense_categories c where c.code=payload->>'categoryCode'
       and c.is_operating_expense and not c.requires_purchase) then
    raise exception 'invalid_payload' using errcode='22023';
  end if;
  result:=public.expense_record(p_envelope);
  if result->>'kind'<>'result' or result->>'state'<>'accepted' then return result; end if;
  expense_id:=(payload->>'expenseId')::uuid;
  select e.business_date,e.recorded_at into expense_date,expense_recorded_at
    from public.expenses e where e.shop_id=shop and e.operation_id=(parsed->>'operation_id')::uuid
      and e.id=expense_id and e.shop_session_id is null and e.payment_source='non_till';
  if not found then raise exception 'off_session_expense_missing' using errcode='23514'; end if;
  return result||jsonb_build_object('businessDate',expense_date,'recordedAt',expense_recorded_at,
    'sessionId',null,'provenance','OFF_SESSION_OWNER');
end
$function$;
revoke all on function public.owner_record_off_session_expense_v1(jsonb) from public,anon,service_role;
alter function public.owner_record_off_session_expense_v1(jsonb) owner to postgres;
grant execute on function public.owner_record_off_session_expense_v1(jsonb) to authenticated;
grant execute on function public.owner_record_off_session_expense_v1(jsonb) to authenticated;

-- Date provenance is assigned by PostgreSQL, never by an envelope or client.
create or replace function private.guard_cash_fact_insert() returns trigger
language plpgsql security definer set search_path=''
as $function$
declare expected text; op public.operations; session_date date; accepted_at timestamptz;
begin
 if tg_op<>'INSERT' then raise exception 'cash facts are immutable' using errcode='23514'; end if;
 expected:=new.shop_id::text||':'||new.operation_id::text;
 if current_setting('avyl.operation_claim',true) is distinct from expected
    or current_setting('avyl.operation_execute',true) is distinct from expected then
  raise exception 'cash fact requires trusted operation execution' using errcode='42501';
 end if;
 select * into op from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id;
 if op.actor_user_id is distinct from new.actor_user_id
    or op.shop_session_id is distinct from new.shop_session_id then
  raise exception 'cash fact provenance mismatch' using errcode='23514';
 end if;
 if tg_table_name='expenses' then
  if op.operation_type='owner.expense.record_off_session' then
   if new.shop_session_id is not null or new.payment_source<>'non_till' or new.purchase_id is not null
      or op.actor_role<>'owner'::public.shop_role then
    raise exception 'off-session expense provenance mismatch' using errcode='23514';
   end if;
   accepted_at:=clock_timestamp();
   new.recorded_at:=accepted_at;
   new.business_date:=(accepted_at at time zone 'Africa/Johannesburg')::date;
  else
   if op.shop_session_id is null or new.shop_session_id is distinct from op.shop_session_id then
    raise exception 'session expense provenance mismatch' using errcode='23514';
   end if;
   select s.business_date into session_date from public.shop_sessions s
     where s.shop_id=new.shop_id and s.id=new.shop_session_id;
   if not found then raise exception 'session expense date missing' using errcode='23514'; end if;
   new.business_date:=session_date;
  end if;
 end if;
 if tg_table_name='cash_movements' and current_setting('avyl.cash_write',true) is distinct from expected then
  raise exception 'cash movement requires trusted cash writer' using errcode='42501';
 end if;
 return new;
end
$function$;

-- Cash conservation extends the accepted-expense branch, retaining every
-- existing assertion and adding the sessionless non-till shape.
do $cash_assertion$
declare source text; old_type text; new_type text; old_branch text; new_branch text; old_tail text; new_tail text;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_cash_operation(uuid,uuid)'::regprocedure);
  old_type:=$old$if expense_count>0 and op.operation_type<>'expense.record' and not (op.operation_type='purchase.record_emergency' and op.payload_version=2) then$old$;
  new_type:=$new$if expense_count>0 and op.operation_type not in ('expense.record','owner.expense.record_off_session') and not (op.operation_type='purchase.record_emergency' and op.payload_version=2) then$new$;
  old_branch:=$old$if op.operation_type='expense.record' and op.state='accepted' then$old$;
  new_branch:=$new$if op.operation_type in ('expense.record','owner.expense.record_off_session') and op.state='accepted' then$new$;
  old_tail:=$old$ if movement_count>0 and op.state<>'accepted' then raise exception 'cash movement requires accepted operation' using errcode='23514'; end if;$old$;
  new_tail:=$new$ if op.operation_type='owner.expense.record_off_session' and op.state='accepted' and
   (expense_count<>1 or movement_count<>0 or exists(select 1 from public.expenses e
     join public.expense_categories c on c.code=e.category_code
     where e.shop_id=target_shop and e.operation_id=target_operation
       and (e.shop_session_id is not null or e.payment_source<>'non_till' or e.purchase_id is not null
         or not c.is_operating_expense or c.requires_purchase))) then
    raise exception 'off-session expense conservation mismatch' using errcode='23514';
  end if;
 if movement_count>0 and op.state<>'accepted' then raise exception 'cash movement requires accepted operation' using errcode='23514'; end if;$new$;
  if pg_catalog.strpos(source,old_type)=0 or pg_catalog.strpos(source,old_branch)=0
     or pg_catalog.strpos(source,old_tail)=0 then
    raise exception 'sprint_3c_cash_assertion_anchor_failed' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,old_type,new_type);
  source:=pg_catalog.replace(source,old_branch,new_branch);
  source:=pg_catalog.replace(source,old_tail,new_tail);
  execute source;
end
$cash_assertion$;

create index expenses_business_date_register_idx
  on public.expenses(shop_id,business_date desc,recorded_at desc,id desc);

commit;
