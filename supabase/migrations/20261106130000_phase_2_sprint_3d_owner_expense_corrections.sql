begin;

do $preflight$
begin
  if current_setting('server_version_num')::integer / 10000 <> 17
     or (select max(version) from supabase_migrations.schema_migrations) <> '20261106120000'
     or exists(select 1 from supabase_migrations.schema_migrations where version > '20261106120000')
     or not rcss_resolution.resolution_boundary_intact()
     or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)
     or exists(select 1 from public.operation_types where code='owner.expense.correct') then
    raise exception 'sprint_3d_expense_correction_preflight_failed' using errcode='P0001';
  end if;
end
$preflight$;

insert into public.operation_types(code,min_payload_version,max_payload_version)
values ('owner.expense.correct',1,1);

-- Correction operations are online Owner commands with no session. Keep the
-- existing reservation shapes and the Sprint 3C off-session expense shape.
alter table public.operations drop constraint operations_session_binding_check;
alter table public.operations add constraint operations_session_binding_check check (
  shop_session_id is not null
  or (
    (operation_type='owner.expense.record_off_session' and payload_version=1
      and actor_role='owner'::public.shop_role
      and state in ('claimed','accepted','rejected','needs_attention')
      and device_id is not null and local_sequence is not null)
    or (operation_type='owner.expense.correct' and payload_version=1
      and actor_role='owner'::public.shop_role
      and state in ('claimed','accepted','rejected','needs_attention')
      and device_id is not null and local_sequence is not null)
    or (operation_type='sale.create' and payload_version=3
      and state in ('reserved','rejected') and local_sequence is null and device_id is null
      and reservation_membership_id is not null and reservation_request_id is not null
      and reservation_expires_at is not null and actor_role='worker'::public.shop_role)
  )
);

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
  or (operation_type in ('owner.expense.record_off_session','owner.expense.correct')
    and actor_role='owner'::public.shop_role
    and state in ('claimed','accepted','rejected','needs_attention')
    and device_id is not null and local_sequence is not null and shop_session_id is null)
);

-- Snapshot FK makes original amount, category, and accounting date immutable
-- evidence on each correction row rather than values supplied by the client.
alter table public.expenses add constraint expenses_correction_origin_key
  unique(shop_id,id,amount_cents,category_code,business_date);

create table public.owner_expense_corrections (
  shop_id uuid not null,
  id uuid not null default gen_random_uuid(),
  operation_id uuid not null,
  original_expense_id uuid not null,
  original_amount_cents bigint not null check(original_amount_cents>0),
  original_category_code text not null,
  original_business_date date not null,
  correction_type text not null check(correction_type in
    ('erroneous_reversal','duplicate_reversal','category_correction','amount_correction')),
  reason text not null check(length(reason) between 1 and 200),
  corrected_amount_cents bigint check(corrected_amount_cents is null or corrected_amount_cents>0),
  corrected_category_code text references public.expense_categories(code) on delete restrict,
  amount_delta_cents bigint not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  actor_membership_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  correction_accounting_date date not null,
  primary key(shop_id,id),
  unique(shop_id,operation_id),
  unique(shop_id,original_expense_id),
  unique(shop_id,id,operation_id,actor_user_id),
  foreign key(shop_id,operation_id,actor_user_id)
    references public.operations(shop_id,operation_id,actor_user_id) on delete restrict,
  foreign key(actor_membership_id,shop_id,actor_user_id)
    references public.shop_memberships(id,shop_id,user_id) on delete restrict,
  foreign key(shop_id,original_expense_id,original_amount_cents,original_category_code,original_business_date)
    references public.expenses(shop_id,id,amount_cents,category_code,business_date) on delete restrict,
  check(
    (correction_type in ('erroneous_reversal','duplicate_reversal')
      and corrected_amount_cents is null and corrected_category_code is null
      and amount_delta_cents::numeric=-original_amount_cents::numeric)
    or (correction_type='amount_correction'
      and corrected_amount_cents is not null and corrected_category_code is null
      and amount_delta_cents::numeric=corrected_amount_cents::numeric-original_amount_cents::numeric)
    or (correction_type='category_correction'
      and corrected_amount_cents is null and corrected_category_code is not null
      and corrected_category_code is distinct from original_category_code and amount_delta_cents=0)
  )
);
create index owner_expense_corrections_period_idx
  on public.owner_expense_corrections(shop_id,correction_accounting_date desc,recorded_at desc,id desc);
alter table public.owner_expense_corrections enable row level security;
revoke all on public.owner_expense_corrections from public,anon,authenticated,service_role;
grant select on public.owner_expense_corrections to service_role;

create function private.owner_expense_correction_payload_valid(p jsonb)
returns boolean language plpgsql immutable set search_path=''
as $function$
declare kind text; amount_text text; reason_value text;
begin
  if jsonb_typeof(p)<>'object' or not(p?'originalExpenseId' and p?'correctionType' and p?'reason')
    or jsonb_typeof(p->'originalExpenseId')<>'string'
    or coalesce(p->>'originalExpenseId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or jsonb_typeof(p->'correctionType')<>'string'
    or jsonb_typeof(p->'reason')<>'string' then return false; end if;
  kind:=p->>'correctionType';
  reason_value:=private.normalize_expense_note(p->>'reason');
  if length(reason_value) not between 1 and 200
    or private.contains_control_or_format(reason_value)
    or private.contains_id_like_digits(reason_value) then return false; end if;
  if kind in ('erroneous_reversal','duplicate_reversal') then
    return (select count(*)=3 from jsonb_object_keys(p))
      and not(p?'correctedAmountCents') and not(p?'correctedCategoryCode');
  elsif kind='amount_correction' then
    amount_text:=p->>'correctedAmountCents';
    return (select count(*)=4 from jsonb_object_keys(p)) and p?'correctedAmountCents'
      and not(p?'correctedCategoryCode') and jsonb_typeof(p->'correctedAmountCents')='string'
      and coalesce(amount_text,'') ~ '^[1-9][0-9]{0,18}$'
      and amount_text::numeric<=9223372036854775807;
  elsif kind='category_correction' then
    return (select count(*)=4 from jsonb_object_keys(p)) and p?'correctedCategoryCode'
      and not(p?'correctedAmountCents') and jsonb_typeof(p->'correctedCategoryCode')='string';
  end if;
  return false;
exception when others then return false;
end
$function$;
revoke all on function private.owner_expense_correction_payload_valid(jsonb) from public,anon,authenticated,service_role;

create function private.guard_owner_expense_correction_insert()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare op public.operations; accepted_at timestamptz;
begin
  if tg_op<>'INSERT' then raise exception 'expense corrections are immutable' using errcode='23514'; end if;
  if current_setting('avyl.operation_claim',true) is distinct from new.shop_id::text||':'||new.operation_id::text
     or current_setting('avyl.operation_execute',true) is distinct from new.shop_id::text||':'||new.operation_id::text then
    raise exception 'expense correction requires trusted operation execution' using errcode='42501';
  end if;
  select * into op from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id;
  if not found or op.operation_type<>'owner.expense.correct' or op.actor_role<>'owner'::public.shop_role
    or op.actor_user_id is distinct from new.actor_user_id or op.shop_session_id is not null or op.state<>'claimed'
    or not exists(select 1 from public.shop_memberships m where m.shop_id=new.shop_id and m.id=new.actor_membership_id
      and m.user_id=new.actor_user_id and m.role='owner'::public.shop_role and m.revoked_at is null) then
    raise exception 'expense correction provenance mismatch' using errcode='23514';
  end if;
  accepted_at:=clock_timestamp();
  new.recorded_at:=accepted_at;
  new.correction_accounting_date:=(accepted_at at time zone 'Africa/Johannesburg')::date;
  return new;
end
$function$;
create trigger owner_expense_corrections_guard before insert or update or delete
  on public.owner_expense_corrections for each row execute function private.guard_owner_expense_correction_insert();
create trigger owner_expense_corrections_no_truncate before truncate
  on public.owner_expense_corrections for each statement execute function private.reject_cash_truncate();
revoke all on function private.guard_owner_expense_correction_insert() from public,anon,authenticated,service_role;

create or replace function private.operation_execution_policy(p_operation_type text,p_payload_version integer)
returns jsonb language sql immutable set search_path=''
as $function$
  select case
    when p_operation_type='owner.expense.correct' and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty',
        'missingSession','not_applicable','gate','owner_expense_correction_v1')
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
    when p_gate in ('owner_off_session_expense_v1','owner_expense_correction_v1')
      and p_current_role<>'owner'::public.shop_role then 'not_authorized'
  end
$function$;
revoke all on function private.run_operation_gate(text,public.shop_role) from public,anon,authenticated,service_role;

-- The generic parser still accepts JSON null only for explicitly registered
-- sessionless Owner operations. Keep the null in the semantic operation hash.
do $operation_kernel$
declare source text; old_null text; new_null text; old_session text; new_session text;
  old_commit text; new_commit text;
begin
  source:=pg_catalog.pg_get_functiondef('private.parse_operation_envelope(jsonb)'::regprocedure);
  old_null:=$old$if not (p_envelope->>'operationType'='owner.expense.record_off_session' and p_envelope->>'payloadVersion'='1') then$old$;
  new_null:=$new$if not ((p_envelope->>'operationType' in ('owner.expense.record_off_session','owner.expense.correct') and p_envelope->>'payloadVersion'='1')) then$new$;
  if pg_catalog.strpos(source,old_null)=0 then raise exception 'sprint_3d_parser_anchor_failed' using errcode='P0001'; end if;
  execute pg_catalog.replace(source,old_null,new_null);

  source:=pg_catalog.pg_get_functiondef('private.begin_operation(jsonb,text)'::regprocedure);
  old_session:=$old$if p->'session_id' is distinct from 'null'::jsonb
       and not exists(select 1 from public.shop_sessions s where s.id=(p->>'session_id')::uuid and s.shop_id=(p->>'shop_id')::uuid) then$old$;
  new_session:=$new$if p->'session_id' is distinct from 'null'::jsonb
       and not exists(select 1 from public.shop_sessions s where s.id=(p->>'session_id')::uuid and s.shop_id=(p->>'shop_id')::uuid) then$new$;
  if pg_catalog.strpos(source,old_session)=0 then raise exception 'sprint_3d_begin_operation_anchor_failed' using errcode='P0001'; end if;
  -- This is the Sprint 3C null-session guard, retained verbatim and verified.
  if pg_catalog.strpos(source,'p->''session_id'' is distinct from ''null''::jsonb')=0 then
    raise exception 'sprint_3d_begin_operation_session_boundary_failed' using errcode='P0001';
  end if;

  source:=pg_catalog.pg_get_functiondef('private.assert_operation_commit(uuid,uuid)'::regprocedure);
  old_commit:=$old$if op.state = 'accepted' and op.operation_type<>'owner.expense.record_off_session' and not exists ($old$;
  new_commit:=$new$if op.state = 'accepted' and op.operation_type not in ('owner.expense.record_off_session','owner.expense.correct') and not exists ($new$;
  if pg_catalog.strpos(source,old_commit)=0 then raise exception 'sprint_3d_commit_anchor_failed' using errcode='P0001'; end if;
  source:=pg_catalog.replace(source,old_commit,new_commit);
  old_commit:=$old$  if not exists (select 1 from public.operation_payloads p where p.shop_id=op.shop_id and p.operation_id=op.operation_id)$old$;
  new_commit:=$new$  if op.state='accepted' and op.operation_type='owner.expense.correct' and (
    (select count(*) from public.owner_expense_corrections c where c.shop_id=op.shop_id and c.operation_id=op.operation_id)<>1
    or exists(select 1 from public.expenses e where e.shop_id=op.shop_id and e.operation_id=op.operation_id)
    or exists(select 1 from public.cash_movements m where m.shop_id=op.shop_id and m.operation_id=op.operation_id)
    or exists(select 1 from public.inventory_movements m where m.shop_id=op.shop_id and m.operation_id=op.operation_id)
    or exists(select 1 from public.credit_repayments r where r.shop_id=op.shop_id and r.operation_id=op.operation_id)
    or exists(select 1 from public.credit_obligations r where r.shop_id=op.shop_id and r.operation_id=op.operation_id)
  ) then raise exception 'expense correction conservation failed' using errcode='23514'; end if;
  if not exists (select 1 from public.operation_payloads p where p.shop_id=op.shop_id and p.operation_id=op.operation_id)$new$;
  if pg_catalog.strpos(source,old_commit)=0 then raise exception 'sprint_3d_commit_effect_anchor_failed' using errcode='P0001'; end if;
  execute pg_catalog.replace(source,old_commit,new_commit);
end
$operation_kernel$;

create function public.owner_correct_expense_v1(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare parsed jsonb; shop uuid; actor uuid; membership uuid; current_membership uuid;
  started jsonb; op public.operations; payload jsonb; original public.expenses;
  correction_kind text; reason_value text; corrected_amount bigint; corrected_category text;
  amount_delta numeric; correction_id uuid; conflict_name text;
begin
  actor:=auth.uid();
  if auth.role() is distinct from 'authenticated' or actor is null
    or jsonb_typeof(p_envelope)<>'object'
    or p_envelope->>'operationType'<>'owner.expense.correct'
    or p_envelope->>'payloadVersion'<>'1' then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  parsed:=private.parse_operation_envelope(p_envelope);
  shop:=(parsed->>'shop_id')::uuid;
  membership:=nullif(p_envelope->>'actorMembershipId','')::uuid;
  select m.id into current_membership from public.shop_memberships m
    where m.shop_id=shop and m.user_id=actor and m.role='owner'::public.shop_role and m.revoked_at is null for share;
  if not found or membership is distinct from current_membership then
    raise exception 'not_authorized' using errcode='42501';
  end if;

  started:=private.begin_operation(p_envelope,'owner.expense.correct');
  if started->>'kind'<>'execute' then return started; end if;
  payload:=parsed->'payload';
  if not private.owner_expense_correction_payload_valid(payload) then
    return private.finish_operation(shop,(started->>'operationId')::uuid,'rejected','invalid_payload','{}'::jsonb);
  end if;
  select o.* into op from public.operations o
    where o.shop_id=shop and o.operation_id=(started->>'operationId')::uuid;
  if op.actor_role<>'owner'::public.shop_role or op.shop_session_id is not null then
    return private.finish_operation(shop,op.operation_id,'rejected','not_authorized','{}'::jsonb);
  end if;
  correction_kind:=payload->>'correctionType';
  reason_value:=private.normalize_expense_note(payload->>'reason');
  select e.* into original from public.expenses e
    where e.shop_id=shop and e.id=(payload->>'originalExpenseId')::uuid for update;
  if not found then return private.finish_operation(shop,op.operation_id,'rejected','unsupported_expense','{}'::jsonb); end if;
  if original.payment_source<>'non_till' or original.purchase_id is not null
    or not exists(select 1 from public.expense_categories c where c.code=original.category_code
      and c.is_operating_expense and not c.requires_purchase)
    or not exists(select 1 from public.operations source_op where source_op.shop_id=shop
      and source_op.operation_id=original.operation_id and source_op.state='accepted'
      and source_op.actor_role='owner'::public.shop_role
      and source_op.operation_type in ('expense.record','owner.expense.record_off_session')) then
    return private.finish_operation(shop,op.operation_id,'rejected','unsupported_expense','{}'::jsonb);
  end if;
  if exists(select 1 from public.owner_expense_corrections c
      where c.shop_id=shop and c.original_expense_id=original.id) then
    return private.finish_operation(shop,op.operation_id,'rejected','expense_already_corrected','{}'::jsonb);
  end if;

  corrected_amount:=nullif(payload->>'correctedAmountCents','')::bigint;
  corrected_category:=nullif(payload->>'correctedCategoryCode','');
  if correction_kind='amount_correction' then
    if corrected_amount=original.amount_cents then
      return private.finish_operation(shop,op.operation_id,'rejected','correction_has_no_effect','{}'::jsonb);
    end if;
    amount_delta:=corrected_amount::numeric-original.amount_cents::numeric;
  elsif correction_kind='category_correction' then
    amount_delta:=0;
    if corrected_category=original.category_code then
      return private.finish_operation(shop,op.operation_id,'rejected','correction_has_no_effect','{}'::jsonb);
    end if;
    if not exists(select 1 from public.expense_categories c where c.code=corrected_category
        and c.is_operating_expense and not c.requires_purchase) then
      return private.finish_operation(shop,op.operation_id,'rejected','unsupported_category','{}'::jsonb);
    end if;
  else
    amount_delta:=-original.amount_cents::numeric;
  end if;
  if amount_delta not between -9223372036854775808::numeric and 9223372036854775807::numeric then
    return private.finish_operation(shop,op.operation_id,'rejected','amount_out_of_range','{}'::jsonb);
  end if;

  begin
    insert into public.owner_expense_corrections(shop_id,operation_id,original_expense_id,
      original_amount_cents,original_category_code,original_business_date,correction_type,reason,
      corrected_amount_cents,corrected_category_code,amount_delta_cents,actor_user_id,actor_membership_id,
      correction_accounting_date)
    values(shop,op.operation_id,original.id,original.amount_cents,original.category_code,original.business_date,
      correction_kind,reason_value,corrected_amount,corrected_category,amount_delta::bigint,actor,membership,
      (clock_timestamp() at time zone 'Africa/Johannesburg')::date)
    returning id into correction_id;
  exception when unique_violation then
    get stacked diagnostics conflict_name=constraint_name;
    if conflict_name='owner_expense_corrections_shop_id_original_expense_id_key' then
      return private.finish_operation(shop,op.operation_id,'rejected','expense_already_corrected','{}'::jsonb);
    elsif conflict_name='owner_expense_corrections_pkey' then
      return private.finish_operation(shop,op.operation_id,'rejected','entity_id_conflict','{}'::jsonb);
    end if;
    raise;
  end;
  return private.finish_operation(shop,op.operation_id,'accepted','expense_corrected',
    jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','expense_correction','id',correction_id))));
end
$function$;
alter function public.owner_correct_expense_v1(jsonb) owner to postgres;
revoke all on function public.owner_correct_expense_v1(jsonb) from public,anon,service_role;
grant execute on function public.owner_correct_expense_v1(jsonb) to authenticated;

do $postconditions$
begin
  if not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.owner_correct_expense_v1(jsonb)'::regprocedure
      and p.proowner='postgres'::regrole::oid and p.prosecdef
      and p.proconfig=array['search_path=""']::text[]
      and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[])
    or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'sprint_3d_correction_security_postcondition_failed' using errcode='P0001';
  end if;
end
$postconditions$;

commit;
