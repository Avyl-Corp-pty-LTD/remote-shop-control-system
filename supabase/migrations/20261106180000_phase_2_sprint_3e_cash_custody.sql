begin;

do $preflight$
begin
  if current_setting('server_version_num')::integer/10000<>17
     or (select count(*) from supabase_migrations.schema_migrations)<>180
     or (select max(version) from supabase_migrations.schema_migrations)<>'20261106170000'
     or exists(select 1 from supabase_migrations.schema_migrations where version>'20261106170000')
     or not exists(select 1 from supabase_migrations.schema_migrations
       where version='20261106170000' and name='phase_2_sprint_3d_credit_consumer_capability_completion')
     or (select count(*) from public.operation_types where code='bank_deposit.record' and min_payload_version=1 and max_payload_version=1)<>1
     or exists(select 1 from public.operation_types where code in ('cash_deposit.request','cash_deposit.decision','cash_deposit.cancel','cash_deposit.delivery_report','cash_deposit.evidence_review'))
     or not rcss_resolution.resolution_boundary_intact()
     or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'sprint_3e_cash_custody_precondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13_3_capabilities();
  perform private.assert_sprint13c_capabilities();
  perform private.assert_sprint13_2a_capabilities();
end
$preflight$;

insert into public.operation_types(code,min_payload_version,max_payload_version) values
 ('cash_deposit.request',1,1),('cash_deposit.decision',1,1),('cash_deposit.cancel',1,1),
 ('cash_deposit.delivery_report',1,1),('cash_deposit.evidence_review',1,1);
update public.operation_types set max_payload_version=2 where code='bank_deposit.record' and min_payload_version=1;

-- Custody commands are session-bound, online-only canonical operations with no
-- deferred dependencies. V1 bank-deposit requests remain replayable only when
-- already accepted; new v1 attempts still fail in the writer.
create or replace function private.operation_execution_policy(p_operation_type text,p_payload_version integer)
returns jsonb language sql immutable set search_path=''
as $function$
  select case
    when p_operation_type in ('cash_deposit.request','cash_deposit.decision','cash_deposit.cancel',
      'cash_deposit.delivery_report','cash_deposit.evidence_review') and p_payload_version=1 then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
    when p_operation_type='bank_deposit.record' and p_payload_version in (1,2) then
      jsonb_build_object('membershipProvenance','required','dependencies','require_empty','missingSession','terminal_needs_attention','gate',null)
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

-- Repin both capability contracts that fingerprint operation_execution_policy.
-- Their predecessor hashes, successor hashes, and function inventories are
-- fixed anchors. A source mismatch aborts instead of blessing a new fingerprint.
do $sprint_3e_policy_capability_repin$
declare source text; actual_policy_hash text;
  new_policy_hash constant text:='693ba5e907b1711907ae88264b0af086496be0c676baa2bdd2d94017901da33d';
  old_policy_hash constant text:='38347aea12bfb97130efd9304bec5418f2c7f25c27cf34831c1d443fbbe77470';
  owner_oid oid; secdef boolean; config text[]; acl aclitem[]; count_graph bigint; graph_hash text;
  manifest_source text;
  old_graph_hash constant text:='3647ee21f4c382db710495a61626c92ef21231d99e11d2b0884bbd0c07e22557';
  successor_graph_hash constant text:='4ae7b4247af774ecfd9d6b3700588fb12d1e79c1645b9ce261130abb9fd63b69';
begin
  actual_policy_hash:=encode(extensions.digest(pg_catalog.pg_get_functiondef('private.operation_execution_policy(text,integer)'::regprocedure),'sha256'),'hex');
  if actual_policy_hash is distinct from new_policy_hash then
    raise exception 'sprint_3e_operation_policy_successor_mismatch' using errcode='P0001';
  end if;
  select p.proowner,p.prosecdef,p.proconfig,p.proacl into owner_oid,secdef,config,acl from pg_catalog.pg_proc p
    where p.oid='private.assert_sprint13c_capabilities()'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  if owner_oid is distinct from 'postgres'::regrole::oid or secdef is distinct from true
     or config is distinct from array['search_path=""']::text[] or acl is distinct from '{postgres=X/postgres}'::aclitem[]
     or pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_policy_hash,''))<>64 then
    raise exception 'sprint_3e_operation_policy_anchor_failed' using errcode='P0001';
  end if;
  execute pg_catalog.replace(source,old_policy_hash,new_policy_hash);

  select p.proowner,p.prosecdef,p.proconfig,p.proacl into owner_oid,secdef,config,acl from pg_catalog.pg_proc p
    where p.oid='rcss_resolution.resolution_boundary_manifest()'::regprocedure;
  manifest_source:=pg_catalog.pg_get_functiondef('rcss_resolution.resolution_boundary_manifest()'::regprocedure);
  if owner_oid is distinct from 'postgres'::regrole::oid or secdef is distinct from true
     or config is distinct from array['search_path=""']::text[] or acl is distinct from '{postgres=X/postgres}'::aclitem[]
     or pg_catalog.length(manifest_source)-pg_catalog.length(pg_catalog.replace(manifest_source,old_graph_hash,''))<>64 then
    raise exception 'sprint_3e_c1c7_manifest_anchor_failed' using errcode='P0001';
  end if;
  perform pg_catalog.set_config('search_path','pg_catalog',true);
  with pinned_functions as (
    select unnest(array[
      'public.resolution_verify(jsonb)'::regprocedure,'public.resolution_acknowledge(jsonb)'::regprocedure,
      'public.resolution_withdraw(jsonb)'::regprocedure,'public.recovery_claim_submit(jsonb)'::regprocedure,
      'rcss_resolution.resolution_append(jsonb,jsonb,uuid[])'::regprocedure,'rcss_resolution.resolution_begin(jsonb,text)'::regprocedure,
      'rcss_resolution.resolution_finish(uuid,uuid,text,text,jsonb)'::regprocedure,'rcss_resolution.resolution_lock_context(uuid,uuid)'::regprocedure,
      'rcss_resolution.recovery_claim_lock_context(uuid,uuid,uuid[])'::regprocedure,'rcss_resolution.resolution_snapshot(uuid,text,uuid)'::regprocedure,
      'rcss_resolution.resolution_exposure_v1(uuid,text,integer,jsonb)'::regprocedure,'rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid)'::regprocedure,
      'rcss_resolution.resolution_residue_present(uuid,uuid)'::regprocedure,'rcss_resolution.recovery_claim_snapshot(uuid,uuid,jsonb)'::regprocedure,
      'rcss_resolution.assert_resolution_record(uuid,uuid)'::regprocedure,'rcss_resolution.resolution_boundary_intact()'::regprocedure,
      'rcss_resolution.resolution_guard_context(text,uuid,uuid,xid8)'::regprocedure,'rcss_resolution.resolution_subject_eligible(uuid,text,uuid)'::regprocedure
    ]) oid
    union
    select p.oid from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where (n.nspname='private' and p.proname=any(array[
      'begin_operation','finish_operation','enroll_device_actor','preserve_revoked_operation','operation_result_json',
      'evaluate_operation_dependencies','operation_dependency_cycle','operation_origin_membership','operation_execution_policy',
      'operation_minimum_gate','run_operation_gate','offline_operation_eligible','parse_operation_envelope','operation_semantic_hash',
      'canonical_json_text','validate_canonical_keys','validate_operation_result_metadata','revoked_preservation_limit',
      'cash_payload_valid','expense_payload_v2_valid','parse_sale_payload_v1','parse_sale_payload_v2','parse_sale_payload_v3',
      'owner_operation_effect_risk','stock_count_line_decision_state','stock_operation_quantity_provenance',
      'contains_control_or_format','contains_id_like_digits','guard_operation_write','guard_operation_payload',
      'guard_operation_conflict','guard_operation_dependency','guard_device_identity','guard_device_actor',
      'reject_operation_truncate','check_operation_commit','assert_operation_commit','check_operation_sale_commit',
      'assert_operation_sale_commit','check_inventory_source','assert_inventory_source','check_cash_operation_commit',
      'assert_cash_operation','check_repayment_operation_commit','assert_repayment_operation','check_sale_correction_integrity',
      'assert_sale_correction_integrity'
    ]::text[])) or (n.nspname='rcss_resolution' and p.proname=any(array[
      'guard_resolution_insert','reject_resolution_mutation','check_claim_payload_pair','check_resolution_record_commit'
    ]::text[]))
  ), graph_rows as (
    select n.nspname||'.'||p.proname||'('||pg_catalog.pg_get_function_identity_arguments(p.oid)||')' signature,
      encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') fingerprint
    from pinned_functions f join pg_catalog.pg_proc p on p.oid=f.oid join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  )
  select count(*),encode(extensions.digest(convert_to(string_agg(signature||':'||fingerprint,E'\n' order by signature),'UTF8'),'sha256'),'hex')
    into count_graph,graph_hash from graph_rows;
  perform pg_catalog.set_config('search_path','',true);
  if count_graph<>69 or graph_hash is distinct from successor_graph_hash then
    raise exception 'sprint_3e_c1c7_graph_mismatch' using errcode='P0001',
      detail=count_graph::text||':'||coalesce(graph_hash,'NULL');
  end if;
  execute pg_catalog.replace(manifest_source,old_graph_hash,successor_graph_hash);
  perform private.assert_sprint13c_capabilities();
  perform private.assert_sprint13_3_capabilities();
  perform private.assert_sprint13_2a_capabilities();
end
$sprint_3e_policy_capability_repin$;

create table public.cash_deposit_requests (
  shop_id uuid not null,
  request_id uuid not null,
  operation_id uuid not null,
  shop_session_id uuid not null,
  requester_user_id uuid not null references auth.users(id) on delete restrict,
  amount_cents bigint not null check(amount_cents>0),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,request_id),
  unique(shop_id,operation_id),
  unique(shop_id,request_id,shop_session_id,requester_user_id,amount_cents),
  foreign key(shop_id,operation_id) references public.operations(shop_id,operation_id) on delete restrict,
  foreign key(shop_session_id,shop_id) references public.shop_sessions(id,shop_id) on delete restrict
);

create table public.cash_deposit_events (
  shop_id uuid not null,
  event_id uuid not null default gen_random_uuid(),
  request_id uuid not null,
  operation_id uuid not null,
  event_seq integer not null check(event_seq>0),
  event_type text not null check(event_type in ('REQUESTED','APPROVED','REJECTED','CANCELLED','HANDED_OVER','DELIVERY_REPORTED','OWNER_REVIEWED')),
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  actor_role public.shop_role not null,
  amount_cents bigint,
  custodian_user_id uuid references auth.users(id) on delete restrict,
  giver_user_id uuid references auth.users(id) on delete restrict,
  bank_reference text,
  evidence_metadata text,
  review_outcome text check(review_outcome in ('ACCEPTED','INSUFFICIENT')),
  note text,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(shop_id,event_id),
  unique(shop_id,operation_id),
  unique(shop_id,request_id,event_seq),
  foreign key(shop_id,request_id) references public.cash_deposit_requests(shop_id,request_id) on delete restrict,
  foreign key(shop_id,operation_id) references public.operations(shop_id,operation_id) on delete restrict,
  check(amount_cents is null or amount_cents>0),
  check(note is null or (length(note) between 1 and 200 and note !~ '[[:cntrl:]]')),
  check(bank_reference is null or (length(bank_reference) between 1 and 120 and bank_reference !~ '[[:cntrl:]]')),
  check(evidence_metadata is null or (length(evidence_metadata) between 1 and 500 and evidence_metadata !~ '[[:cntrl:]]'))
);
create unique index cash_deposit_decision_once_uidx on public.cash_deposit_events(shop_id,request_id)
  where event_type in ('APPROVED','REJECTED');
create unique index cash_deposit_lifecycle_event_once_uidx on public.cash_deposit_events(shop_id,request_id,event_type)
  where event_type in ('CANCELLED','HANDED_OVER','DELIVERY_REPORTED','OWNER_REVIEWED');
create index cash_deposit_request_history_idx on public.cash_deposit_events(shop_id,request_id,event_seq);

alter table public.bank_deposits add column custody_request_id uuid;
alter table public.bank_deposits add column custodian_user_id uuid references auth.users(id) on delete restrict;
alter table public.bank_deposits add column custodian_role public.shop_role;
alter table public.bank_deposits add column handed_over_by uuid references auth.users(id) on delete restrict;
alter table public.bank_deposits add column handed_over_at timestamptz;
alter table public.bank_deposits alter column banked_on drop not null;
alter table public.bank_deposits add constraint bank_deposits_custody_request_fk
  foreign key(shop_id,custody_request_id) references public.cash_deposit_requests(shop_id,request_id) on delete restrict;
alter table public.bank_deposits add constraint bank_deposits_custody_shape check(
  (custody_request_id is null and custodian_user_id is null and custodian_role is null and handed_over_by is null and handed_over_at is null and banked_on is not null)
  or (custody_request_id is not null and custodian_user_id is not null and custodian_role is not null and handed_over_by is not null and handed_over_at is not null and banked_on is null)
);
create unique index bank_deposits_one_custody_handover_uidx on public.bank_deposits(shop_id,custody_request_id)
  where custody_request_id is not null;

-- The shared physical-cash guard normally requires ACTIVE. Permit CLOSING only
-- for this custody handover pair, and only while the current closing attempt
-- has no accepted cash count. All other cash movement writers remain ACTIVE-only.
create or replace function private.assert_custody_open()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare session_row public.shop_sessions; allow_closing boolean:=false;
begin
  if tg_op<>'INSERT' then raise exception 'cash custody facts are immutable' using errcode='42501'; end if;
  if tg_table_name='expenses' then
    if new.payment_source<>'till_cash' then return new; end if;
  elsif tg_table_name='bank_deposits' then
    allow_closing:=new.custody_request_id is not null;
  elsif tg_table_name='cash_movements' then
    allow_closing:=new.movement_type='bank_deposit' and exists(
      select 1 from public.bank_deposits d where d.shop_id=new.shop_id and d.id=new.bank_deposit_id
        and d.custody_request_id is not null and d.shop_session_id=new.shop_session_id);
  end if;
  select s.* into session_row from public.shop_sessions s where s.shop_id=new.shop_id and s.id=new.shop_session_id for update;
  if not found then raise exception 'session_not_active' using errcode='P0001'; end if;
  if not exists(select 1 from public.closing_regime_activations a where a.shop_id=new.shop_id) then return new; end if;
  if session_row.state='active' then return new; end if;
  if session_row.state='closing' and allow_closing
     and not exists(select 1 from public.cash_counts c where c.shop_id=new.shop_id and c.shop_session_id=new.shop_session_id
       and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h
         where h.shop_id=new.shop_id and h.session_id=new.shop_session_id and h.to_state='closing')) then
    return new;
  end if;
  raise exception 'session_not_active' using errcode='P0001';
end
$function$;

-- Keep the legacy deposit view's existing contract semantically settled-only.
-- The custody RPC is the versioned surface for handed-over but unconfirmed cash.
create or replace view private._bank_deposit_view with (security_invoker=true) as
 select d.id,d.shop_id,d.shop_session_id,d.operation_id,d.actor_user_id,d.banked_on,d.policy_id,
  d.amount_cents::text as amount_cents,d.available_before_cents::text as available_before_cents,
  d.petty_cash_target_cents::text as petty_cash_target_cents,d.expected_deposit_cents::text as expected_deposit_cents,
  d.variance_cents::text as variance_cents,d.amount_cents::numeric>d.available_before_cents::numeric as exceeds_available,
  d.recorded_at from public.bank_deposits d where d.custody_request_id is null;

alter table public.cash_deposit_requests enable row level security;
alter table public.cash_deposit_events enable row level security;
alter table public.cash_deposit_requests force row level security;
alter table public.cash_deposit_events force row level security;
create policy cash_deposit_requests_member_read on public.cash_deposit_requests for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=cash_deposit_requests.shop_id and m.user_id=auth.uid() and m.revoked_at is null));
create policy cash_deposit_events_member_read on public.cash_deposit_events for select to authenticated using
 (exists(select 1 from public.shop_memberships m where m.shop_id=cash_deposit_events.shop_id and m.user_id=auth.uid() and m.revoked_at is null));
revoke all on public.cash_deposit_requests,public.cash_deposit_events from authenticated,service_role;

create function private.cash_deposit_append_event(
  p_shop uuid,p_request uuid,p_operation uuid,p_type text,p_actor uuid,p_role public.shop_role,
  p_amount bigint default null,p_custodian uuid default null,p_giver uuid default null,
  p_reference text default null,p_evidence text default null,p_outcome text default null,p_note text default null
) returns public.cash_deposit_events
language plpgsql security definer set search_path='' as $function$
declare next_seq integer; result public.cash_deposit_events;
begin
  select coalesce(max(e.event_seq),0)+1 into next_seq from public.cash_deposit_events e
    where e.shop_id=p_shop and e.request_id=p_request;
  insert into public.cash_deposit_events(shop_id,request_id,operation_id,event_seq,event_type,actor_user_id,actor_role,
    amount_cents,custodian_user_id,giver_user_id,bank_reference,evidence_metadata,review_outcome,note)
  values(p_shop,p_request,p_operation,next_seq,p_type,p_actor,p_role,p_amount,p_custodian,p_giver,p_reference,p_evidence,p_outcome,p_note)
  returning * into result;
  return result;
end
$function$;

create function private.cash_deposit_current_state(p_shop uuid,p_request uuid)
returns text language sql stable security definer set search_path=''
as $function$
  select coalesce((select e.event_type from public.cash_deposit_events e where e.shop_id=p_shop and e.request_id=p_request
    order by e.event_seq desc limit 1),'MISSING')
$function$;

create function private.guard_cash_deposit_event()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare op public.operations; expected text;
begin
  if tg_op<>'INSERT' then raise exception 'cash custody evidence is immutable' using errcode='23514'; end if;
  expected:=new.shop_id::text||':'||new.operation_id::text;
  if current_setting('avyl.operation_claim',true) is distinct from expected
     or current_setting('avyl.operation_execute',true) is distinct from expected then
    raise exception 'cash custody event requires canonical operation' using errcode='42501';
  end if;
  select * into op from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id;
  if not found or op.actor_user_id is distinct from new.actor_user_id or op.actor_role is distinct from new.actor_role then
    raise exception 'cash custody event provenance mismatch' using errcode='23514';
  end if;
  return new;
end
$function$;
create function private.guard_cash_deposit_request()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare op public.operations; expected text;
begin
  if tg_op<>'INSERT' then raise exception 'cash deposit requests are immutable' using errcode='23514'; end if;
  expected:=new.shop_id::text||':'||new.operation_id::text;
  if current_setting('avyl.operation_claim',true) is distinct from expected
     or current_setting('avyl.operation_execute',true) is distinct from expected then
    raise exception 'cash deposit request requires canonical operation' using errcode='42501';
  end if;
  select * into op from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id;
  if not found or op.operation_type<>'cash_deposit.request' or op.actor_role<>'worker'
     or op.actor_user_id is distinct from new.requester_user_id or op.shop_session_id is distinct from new.shop_session_id then
    raise exception 'cash deposit request provenance mismatch' using errcode='23514';
  end if;
  return new;
end
$function$;
create function private.guard_cash_custody_deposit()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare req public.cash_deposit_requests; op public.operations;
begin
  if new.custody_request_id is null then return new; end if;
  select * into req from public.cash_deposit_requests r where r.shop_id=new.shop_id and r.request_id=new.custody_request_id;
  select * into op from public.operations o where o.shop_id=new.shop_id and o.operation_id=new.operation_id;
  if not found or op.operation_type<>'bank_deposit.record' or op.payload_version<>2 or op.actor_role<>'worker'
     or req.shop_session_id is distinct from new.shop_session_id or req.requester_user_id is distinct from new.handed_over_by
     or req.amount_cents is distinct from new.amount_cents
     or not exists(select 1 from public.cash_deposit_events e join public.shop_memberships m
       on m.shop_id=e.shop_id and m.user_id=e.actor_user_id and m.role='owner' and m.revoked_at is null
       where e.shop_id=new.shop_id and e.request_id=new.custody_request_id and e.event_type='APPROVED'
         and e.amount_cents=new.amount_cents and e.custodian_user_id=new.custodian_user_id) then
    raise exception 'cash custody handover provenance mismatch' using errcode='23514';
  end if;
  return new;
end
$function$;
create function private.assert_cash_deposit_operation(target_shop uuid,target_operation uuid)
returns void language plpgsql security definer set search_path=''
as $function$
declare op public.operations; req_count bigint; event_count bigint; deposit_count bigint; movement_count bigint; event_type text;
begin
  select * into op from public.operations o where o.shop_id=target_shop and o.operation_id=target_operation;
  if not found or op.operation_type not like 'cash_deposit.%' and op.operation_type<>'bank_deposit.record' then return; end if;
  select count(*) into req_count from public.cash_deposit_requests r where r.shop_id=target_shop and r.operation_id=target_operation;
  select count(*),min(e.event_type) into event_count,event_type from public.cash_deposit_events e where e.shop_id=target_shop and e.operation_id=target_operation;
  select count(*) into deposit_count from public.bank_deposits d where d.shop_id=target_shop and d.operation_id=target_operation and d.custody_request_id is not null;
  select count(*) into movement_count from public.cash_movements m where m.shop_id=target_shop and m.operation_id=target_operation;
  if op.state<>'accepted' then
    if req_count+event_count+deposit_count+movement_count>0 then raise exception 'nonaccepted custody operation owns facts' using errcode='23514'; end if;
    return;
  end if;
  -- Handle each accepted operation type in its own mutually exclusive branch.
  -- A valid request owns one request row and one REQUESTED event; it must not
  -- fall through to the later event-only lifecycle branch.
  if op.operation_type='cash_deposit.request' then
    if req_count<>1 or event_count<>1 or event_type<>'REQUESTED' or deposit_count<>0 or movement_count<>0 then
      raise exception 'accepted custody request conservation mismatch' using errcode='23514';
    end if;
  elsif op.operation_type='cash_deposit.decision' then
    if req_count<>0 or event_count<>1 or event_type not in ('APPROVED','REJECTED') or deposit_count<>0 or movement_count<>0 then
      raise exception 'accepted custody decision conservation mismatch' using errcode='23514';
    end if;
  elsif op.operation_type='cash_deposit.cancel' then
    if req_count<>0 or event_count<>1 or event_type<>'CANCELLED' or deposit_count<>0 or movement_count<>0 then
      raise exception 'accepted custody cancellation conservation mismatch' using errcode='23514';
    end if;
  elsif op.operation_type='cash_deposit.delivery_report' then
    if req_count<>0 or event_count<>1 or event_type<>'DELIVERY_REPORTED' or deposit_count<>0 or movement_count<>0 then
      raise exception 'accepted custody delivery conservation mismatch' using errcode='23514';
    end if;
  elsif op.operation_type='cash_deposit.evidence_review' then
    if req_count<>0 or event_count<>1 or event_type<>'OWNER_REVIEWED' or deposit_count<>0 or movement_count<>0 then
      raise exception 'accepted custody review conservation mismatch' using errcode='23514';
    end if;
  elsif op.operation_type='bank_deposit.record' and op.payload_version=2 then
    if req_count<>0 or event_count<>1 or event_type<>'HANDED_OVER' or deposit_count<>1 or movement_count<>1 then
      raise exception 'accepted custody handover conservation mismatch' using errcode='23514';
    end if;
    if exists(
      select 1 from public.bank_deposits d where d.shop_id=target_shop and d.operation_id=target_operation
        and (not exists(select 1 from public.cash_deposit_events e where e.shop_id=d.shop_id and e.operation_id=d.operation_id
            and e.event_type='HANDED_OVER' and e.amount_cents=d.amount_cents and e.custodian_user_id=d.custodian_user_id
            and e.giver_user_id=d.handed_over_by)
          or not exists(select 1 from public.cash_movements m where m.shop_id=d.shop_id and m.operation_id=d.operation_id
            and m.bank_deposit_id=d.id and m.movement_type='bank_deposit' and m.direction='out'
            and m.amount_cents=d.amount_cents and m.delta_cents::numeric=-d.amount_cents::numeric
            and m.shop_session_id=d.shop_session_id and m.actor_user_id=d.handed_over_by))
    ) then raise exception 'accepted custody handover amount or provenance mismatch' using errcode='23514';
    end if;
  elsif op.operation_type='bank_deposit.record' and op.payload_version=1 then
    if req_count+event_count+deposit_count<>0 or movement_count<>1 then raise exception 'legacy deposit replay integrity mismatch' using errcode='23514'; end if;
  else
    raise exception 'accepted custody operation has no conservation branch' using errcode='23514';
  end if;
  if event_count=1 and exists(select 1 from public.cash_deposit_events e where e.shop_id=target_shop and e.operation_id=target_operation
    and (e.actor_user_id is distinct from op.actor_user_id or e.actor_role is distinct from op.actor_role)) then
    raise exception 'custody event actor mismatch' using errcode='23514';
  end if;
end
$function$;
create function private.check_cash_deposit_operation()
returns trigger language plpgsql security definer set search_path=''
as $function$
begin
  perform private.assert_cash_deposit_operation(new.shop_id,new.operation_id);
  return null;
end
$function$;
create constraint trigger cash_deposit_operation_guard_from_operation after insert or update on public.operations
  deferrable initially deferred for each row execute function private.check_cash_deposit_operation();
create constraint trigger cash_deposit_operation_guard_from_request after insert on public.cash_deposit_requests
  deferrable initially deferred for each row execute function private.check_cash_deposit_operation();
create constraint trigger cash_deposit_operation_guard_from_event after insert on public.cash_deposit_events
  deferrable initially deferred for each row execute function private.check_cash_deposit_operation();
create trigger cash_deposit_requests_guard before insert on public.cash_deposit_requests
  for each row execute function private.guard_cash_deposit_request();
create trigger cash_deposit_events_guard before insert or update or delete on public.cash_deposit_events
  for each row execute function private.guard_cash_deposit_event();
create trigger bank_deposits_custody_guard before insert on public.bank_deposits
  for each row execute function private.guard_cash_custody_deposit();
create trigger cash_deposit_events_no_truncate before truncate on public.cash_deposit_events
  for each statement execute function private.reject_cash_truncate();
create trigger cash_deposit_requests_no_mutation before update or delete on public.cash_deposit_requests
  for each row execute function private.reject_cash_fact_mutation();
create trigger cash_deposit_requests_no_truncate before truncate on public.cash_deposit_requests
  for each statement execute function private.reject_cash_truncate();

create function public.cash_deposit_command(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare parsed jsonb; payload jsonb; op_type text; started jsonb; shop uuid; op_id uuid; actor uuid; actor_role public.shop_role;
  v_request_id uuid; amount bigint; custodian uuid; request_row public.cash_deposit_requests; current_state text;
  session_row public.shop_sessions; event_kind text; note_text text; reference_text text; evidence_text text; outcome_text text;
begin
  parsed:=private.parse_operation_envelope(p_envelope);
  op_type:=parsed->>'operation_type';
  if op_type not in ('cash_deposit.request','cash_deposit.decision','cash_deposit.cancel','cash_deposit.delivery_report','cash_deposit.evidence_review') then
    raise exception 'unsupported_operation_type' using errcode='22023';
  end if;
  started:=private.begin_operation(p_envelope,op_type);
  if started->>'kind'<>'execute' then return started; end if;
  shop:=(parsed->>'shop_id')::uuid; op_id:=(started->>'operationId')::uuid; actor:=auth.uid();
  select o.actor_role into actor_role from public.operations o where o.shop_id=shop and o.operation_id=op_id;
  payload:=parsed->'payload';
  if op_type='cash_deposit.request' then
    if jsonb_typeof(payload)<>'object' or (select count(*) from jsonb_object_keys(payload))<>2
       or not(payload?'requestId' and payload?'amountCents')
       or coalesce(payload->>'amountCents','') !~ '^[1-9][0-9]{0,18}$'
       or (payload->>'amountCents')::numeric>9223372036854775807
       or coalesce(payload->>'requestId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb);
    end if;
    if actor_role<>'worker' then return private.finish_operation(shop,op_id,'rejected','worker_required','{}'::jsonb); end if;
    v_request_id:=(payload->>'requestId')::uuid; amount:=(payload->>'amountCents')::bigint;
    select * into session_row from public.shop_sessions s where s.shop_id=shop and s.id=(parsed->>'session_id')::uuid for update;
    if not found or session_row.state not in ('active','closing') then return private.finish_operation(shop,op_id,'needs_attention','session_not_active','{}'::jsonb); end if;
    if session_row.state='closing' and exists(select 1 from public.cash_counts c where c.shop_id=shop and c.shop_session_id=session_row.id
      and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h where h.shop_id=shop and h.session_id=session_row.id and h.to_state='closing')) then
      return private.finish_operation(shop,op_id,'needs_attention','session_cash_counted','{}'::jsonb);
    end if;
    insert into public.cash_deposit_requests(shop_id,request_id,operation_id,shop_session_id,requester_user_id,amount_cents)
      values(shop,v_request_id,op_id,session_row.id,actor,amount);
    perform private.cash_deposit_append_event(shop,v_request_id,op_id,'REQUESTED',actor,actor_role,amount);
    return private.finish_operation(shop,op_id,'accepted','deposit_requested',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','cash_deposit_request','id',v_request_id))));
  end if;

  if jsonb_typeof(payload)<>'object' then return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb); end if;
  if coalesce(payload->>'requestId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb);
  end if;
  v_request_id:=(payload->>'requestId')::uuid;
  select * into request_row from public.cash_deposit_requests r where r.shop_id=shop and r.request_id=v_request_id for update;
  if not found then return private.finish_operation(shop,op_id,'rejected','request_not_found','{}'::jsonb); end if;
  current_state:=private.cash_deposit_current_state(shop,v_request_id);
  if (parsed->>'session_id')::uuid is distinct from request_row.shop_session_id then
    return private.finish_operation(shop,op_id,'rejected','request_session_mismatch','{}'::jsonb);
  end if;

  if op_type='cash_deposit.decision' then
    if actor_role<>'owner' then return private.finish_operation(shop,op_id,'rejected','owner_required','{}'::jsonb); end if;
    if (payload-'requestId'-'decision'-'amountCents'-'custodianUserId'-'reason')<>'{}'::jsonb
       or jsonb_typeof(payload->'decision')<>'string' or payload->>'decision' not in ('approve','reject') then return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb); end if;
    if current_state<>'REQUESTED' then return private.finish_operation(shop,op_id,'rejected','request_not_pending','{}'::jsonb); end if;
    if payload->>'decision'='approve' then
      if (select count(*) from jsonb_object_keys(payload))<>4 or not(payload?'amountCents' and payload?'custodianUserId') or payload?'reason' then
        return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb);
      end if;
      if jsonb_typeof(payload->'amountCents')<>'string' or (payload->>'amountCents') !~ '^[1-9][0-9]{0,18}$'
         or (payload->>'amountCents')::numeric>9223372036854775807 or (payload->>'amountCents')::bigint<>request_row.amount_cents
         or coalesce(payload->>'custodianUserId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
         or not exists(select 1 from public.shop_memberships m where m.shop_id=shop and m.user_id=(payload->>'custodianUserId')::uuid and m.revoked_at is null) then
        return private.finish_operation(shop,op_id,'rejected','approval_details_mismatch','{}'::jsonb);
      end if;
      custodian:=(payload->>'custodianUserId')::uuid;
      perform private.cash_deposit_append_event(shop,v_request_id,op_id,'APPROVED',actor,actor_role,request_row.amount_cents,custodian,null,null,null,null,null);
    else
      if (select count(*) from jsonb_object_keys(payload))<>3 or not(payload?'reason') or payload?'amountCents' or payload?'custodianUserId'
         or jsonb_typeof(payload->'reason')<>'string' then return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb); end if;
      note_text:=nullif(btrim(payload->>'reason'),'');
      if note_text is null or length(note_text)>200 then return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb); end if;
      perform private.cash_deposit_append_event(shop,v_request_id,op_id,'REJECTED',actor,actor_role,null,null,null,null,null,null,note_text);
    end if;
  elsif op_type='cash_deposit.cancel' then
    if (payload-'requestId'-'reason')<>'{}'::jsonb then return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb); end if;
    if current_state not in ('REQUESTED','APPROVED') then return private.finish_operation(shop,op_id,'rejected','request_not_cancellable','{}'::jsonb); end if;
    if actor_role<>'owner' and (actor_role<>'worker' or actor<>request_row.requester_user_id) then return private.finish_operation(shop,op_id,'rejected','not_authorized','{}'::jsonb); end if;
    if jsonb_typeof(payload->'reason')<>'string' or length(btrim(payload->>'reason')) not between 1 and 200 then return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb); end if;
    perform private.cash_deposit_append_event(shop,v_request_id,op_id,'CANCELLED',actor,actor_role,null,null,null,null,null,null,btrim(payload->>'reason'));
  elsif op_type='cash_deposit.delivery_report' then
    if (payload-'requestId'-'bankReference'-'evidenceMetadata')<>'{}'::jsonb then return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb); end if;
    if (payload?'bankReference' and jsonb_typeof(payload->'bankReference') not in ('string','null'))
       or (payload?'evidenceMetadata' and jsonb_typeof(payload->'evidenceMetadata') not in ('string','null')) then
      return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb);
    end if;
    select e.custodian_user_id into custodian from public.cash_deposit_events e
      where e.shop_id=shop and e.request_id=v_request_id and e.event_type='APPROVED';
    if current_state<>'HANDED_OVER' or actor is distinct from custodian then return private.finish_operation(shop,op_id,'rejected','custodian_required','{}'::jsonb); end if;
    reference_text:=nullif(btrim(payload->>'bankReference'),''); evidence_text:=nullif(btrim(payload->>'evidenceMetadata'),'');
    perform private.cash_deposit_append_event(shop,v_request_id,op_id,'DELIVERY_REPORTED',actor,actor_role,null,custodian,null,reference_text,evidence_text);
  elsif op_type='cash_deposit.evidence_review' then
    if (payload-'requestId'-'reviewOutcome'-'reviewNote')<>'{}'::jsonb then return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb); end if;
    if (payload?'reviewNote' and jsonb_typeof(payload->'reviewNote') not in ('string','null')) then
      return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb);
    end if;
    if actor_role<>'owner' then return private.finish_operation(shop,op_id,'rejected','owner_required','{}'::jsonb); end if;
    if current_state<>'DELIVERY_REPORTED' then return private.finish_operation(shop,op_id,'rejected','delivery_not_reported','{}'::jsonb); end if;
    outcome_text:=upper(coalesce(payload->>'reviewOutcome',''));
    if outcome_text not in ('ACCEPTED','INSUFFICIENT') then return private.finish_operation(shop,op_id,'rejected','invalid_payload','{}'::jsonb); end if;
    note_text:=nullif(btrim(payload->>'reviewNote'),'');
    select e.custodian_user_id into custodian from public.cash_deposit_events e
      where e.shop_id=shop and e.request_id=v_request_id and e.event_type='APPROVED';
    perform private.cash_deposit_append_event(shop,v_request_id,op_id,'OWNER_REVIEWED',actor,actor_role,null,custodian,null,null,null,outcome_text,note_text);
  end if;
  return private.finish_operation(shop,op_id,'accepted',case op_type when 'cash_deposit.decision' then 'deposit_decision_recorded' when 'cash_deposit.cancel' then 'deposit_cancelled' when 'cash_deposit.delivery_report' then 'delivery_reported' else 'evidence_reviewed' end,
    jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','cash_deposit_request','id',v_request_id))));
end
$function$;

-- The public legacy v1 endpoint is retained for exact historical replay, but a new
-- v1 request is refused. Version 2 is the only writer and is accepted only when it
-- binds a live Owner approval to the immutable request and its named custodian.
create or replace function public.bank_deposit_record(p_envelope jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare started jsonb; env jsonb; p jsonb; op public.operations; shop uuid; oid uuid; actor uuid; sid uuid; deposit_id uuid;
  v_request_id uuid; custodian uuid; amount bigint; s public.shop_sessions; policy public.cash_policies;
  req public.cash_deposit_requests; approval public.cash_deposit_events;
  movement_net numeric; available numeric; expected numeric; variance numeric; projected_cash numeric; watermark bigint; conflict_name text;
begin
  started:=private.begin_operation(p_envelope,'bank_deposit.record'); if started->>'kind'<>'execute' then return started; end if;
  env:=private.parse_operation_envelope(p_envelope); shop:=(env->>'shop_id')::uuid; oid:=(started->>'operationId')::uuid; actor:=auth.uid(); sid:=(env->>'session_id')::uuid;
  select * into op from public.operations o where o.shop_id=shop and o.operation_id=oid;
  p:=env->'payload';
  if op.payload_version=1 then return private.finish_operation(shop,oid,'rejected','cash_custody_required','{}'::jsonb); end if;
  if op.payload_version<>2 or jsonb_typeof(p)<>'object' or (select count(*) from jsonb_object_keys(p))<>4
     or not(p?'depositId' and p?'requestId' and p?'custodianUserId' and p?'amountCents')
     or coalesce(p->>'depositId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or coalesce(p->>'requestId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or coalesce(p->>'custodianUserId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or coalesce(p->>'amountCents','') !~ '^[1-9][0-9]{0,18}$' or (p->>'amountCents')::numeric>9223372036854775807 then
    return private.finish_operation(shop,oid,'rejected','invalid_payload','{}'::jsonb);
  end if;
  deposit_id:=(p->>'depositId')::uuid; v_request_id:=(p->>'requestId')::uuid; custodian:=(p->>'custodianUserId')::uuid; amount:=(p->>'amountCents')::bigint;
  if op.actor_role<>'worker' then return private.finish_operation(shop,oid,'rejected','worker_required','{}'::jsonb); end if;
  select * into s from public.shop_sessions x where x.id=sid and x.shop_id=shop for update;
  if not found or s.state not in ('active','closing') then return private.finish_operation(shop,oid,'needs_attention','session_not_active','{}'::jsonb); end if;
  if s.state='closing' and exists(select 1 from public.cash_counts c where c.shop_id=shop and c.shop_session_id=sid
    and c.closing_attempt_seq=(select max(h.seq) from public.shop_session_state_history h where h.shop_id=shop and h.session_id=sid and h.to_state='closing')) then
    return private.finish_operation(shop,oid,'needs_attention','session_cash_counted','{}'::jsonb);
  end if;
  select * into req from public.cash_deposit_requests r where r.shop_id=shop and r.request_id=v_request_id for update;
  if not found then return private.finish_operation(shop,oid,'rejected','approval_invalid','{}'::jsonb); end if;
  select * into approval from public.cash_deposit_events e where e.shop_id=shop and e.request_id=v_request_id and e.event_type='APPROVED';
  if req.shop_session_id<>sid or req.requester_user_id<>actor or req.amount_cents<>amount
     or private.cash_deposit_current_state(shop,v_request_id)<>'APPROVED'
     or approval.amount_cents is distinct from amount or approval.custodian_user_id is distinct from custodian
     or not exists(select 1 from public.shop_memberships m where m.shop_id=shop and m.user_id=approval.actor_user_id
       and m.role='owner' and m.revoked_at is null)
     or not exists(select 1 from public.shop_memberships m where m.shop_id=shop and m.user_id=custodian and m.revoked_at is null) then
    return private.finish_operation(shop,oid,'rejected','approval_invalid','{}'::jsonb);
  end if;
  if exists(select 1 from public.bank_deposits d where d.shop_id=shop and d.custody_request_id=v_request_id) then
    return private.finish_operation(shop,oid,'rejected','duplicate_handover','{}'::jsonb);
  end if;
  select * into policy from public.cash_policies cp where cp.shop_id=shop order by cp.version_number desc limit 1;
  if not found then return private.finish_operation(shop,oid,'needs_attention','cash_policy_missing','{}'::jsonb); end if;
  select coalesce(sum(m.delta_cents::numeric),0),coalesce(max(m.ledger_seq),0) into movement_net,watermark from public.cash_movements m where m.shop_id=shop and m.shop_session_id=sid;
  select b.basis_cents into available from private.cash_session_basis(shop,sid) b;
  if available is null then return private.finish_operation(shop,oid,'needs_attention','cash_basis_missing','{}'::jsonb); end if;
  available:=movement_net+available;
  expected:=greatest(available-policy.petty_cash_target_cents::numeric,0); variance:=amount::numeric-expected; projected_cash:=available-amount::numeric;
  if available not between -9223372036854775808::numeric and 9223372036854775807::numeric
     or expected not between 0 and 9223372036854775807::numeric
     or variance not between -9223372036854775808::numeric and 9223372036854775807::numeric
     or projected_cash not between -9223372036854775808::numeric and 9223372036854775807::numeric then
    return private.finish_operation(shop,oid,'rejected','amount_out_of_range','{}'::jsonb);
  end if;
  if amount::numeric>available then return private.finish_operation(shop,oid,'rejected','cash_insufficient','{}'::jsonb); end if;
  if exists(select 1 from public.bank_deposits d where d.shop_id=shop and d.id=deposit_id) then return private.finish_operation(shop,oid,'rejected','entity_id_conflict','{}'::jsonb); end if;
  perform set_config('avyl.cash_write',shop::text||':'||oid::text,true);
  insert into public.bank_deposits(id,shop_id,operation_id,shop_session_id,actor_user_id,amount_cents,banked_on,policy_id,
    available_before_cents,petty_cash_target_cents,expected_deposit_cents,variance_cents,custody_request_id,custodian_user_id,custodian_role,handed_over_by,handed_over_at)
  values(deposit_id,shop,oid,sid,actor,amount,null,policy.id,available::bigint,policy.petty_cash_target_cents,expected::bigint,variance::bigint,
    v_request_id,custodian,(select m.role from public.shop_memberships m where m.shop_id=shop and m.user_id=custodian and m.revoked_at is null),actor,clock_timestamp());
  insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,bank_deposit_id)
    values(shop,oid,sid,actor,'bank_deposit',amount,'out',deposit_id);
  perform private.cash_deposit_append_event(shop,v_request_id,oid,'HANDED_OVER',actor,op.actor_role,amount,custodian,actor);
  return private.finish_operation(shop,oid,'accepted','cash_handed_over',jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','cash_deposit_request','id',v_request_id))));
end
$function$;

create function public.cash_deposit_custody_v1(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); role_now public.shop_role; result jsonb;
begin
  select m.role into role_now from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.revoked_at is null;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select jsonb_build_object('contractVersion',1,'asOf',clock_timestamp(),'items',coalesce(jsonb_agg(x.item order by x.recorded_at desc,x.request_id),'[]'::jsonb))
    into result from (
      select r.request_id,r.recorded_at,jsonb_build_object('requestId',r.request_id,'sessionId',r.shop_session_id,
        'requesterUserId',r.requester_user_id,'custodianUserId',(select e.custodian_user_id from public.cash_deposit_events e
          where e.shop_id=r.shop_id and e.request_id=r.request_id and e.event_type='APPROVED'),'amountCents',r.amount_cents::text,
        'state',private.cash_deposit_current_state(r.shop_id,r.request_id),
        'selfReported',coalesce((select d.custodian_role='owner' from public.bank_deposits d where d.shop_id=r.shop_id and d.custody_request_id=r.request_id),false),
        'handoverAt',(select d.handed_over_at from public.bank_deposits d where d.shop_id=r.shop_id and d.custody_request_id=r.request_id),
        'timeline',coalesce((select jsonb_agg(jsonb_build_object('eventId',e.event_id,'eventSeq',e.event_seq,'type',e.event_type,
          'actorUserId',e.actor_user_id,'actorRole',e.actor_role,'amountCents',e.amount_cents::text,'custodianUserId',e.custodian_user_id,
          'giverUserId',e.giver_user_id,'bankReference',e.bank_reference,'evidenceMetadata',e.evidence_metadata,
          'reviewOutcome',e.review_outcome,'note',e.note,'recordedAt',e.recorded_at) order by e.event_seq)
          from public.cash_deposit_events e where e.shop_id=r.shop_id and e.request_id=r.request_id),'[]'::jsonb)) item
      from public.cash_deposit_requests r where r.shop_id=p_shop_id
        and (role_now='owner' or r.requester_user_id=actor or exists(select 1 from public.cash_deposit_events e
          where e.shop_id=r.shop_id and e.request_id=r.request_id and e.event_type='APPROVED' and e.custodian_user_id=actor))
    ) x;
  return result;
end
$function$;

create function public.cash_deposit_eligible_custodians_v1(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare actor uuid:=auth.uid(); items jsonb;
begin
  if actor is null or not exists(select 1 from public.shop_memberships m where m.shop_id=p_shop_id and m.user_id=actor and m.role='owner' and m.revoked_at is null) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('userId',m.user_id,'role',m.role) order by m.role,m.user_id),'[]'::jsonb)
    into items from public.shop_memberships m where m.shop_id=p_shop_id and m.revoked_at is null;
  return jsonb_build_object('contractVersion',1,'asOf',clock_timestamp(),'items',items);
end
$function$;

create function public.owner_report_cash_v5(p_shop_id uuid,p_period text,p_anchor_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' set statement_timeout='10s'
as $function$
declare result jsonb; from_date date; to_date date; session_rows jsonb; totals jsonb; custody_actual numeric; custody_expected numeric;
begin
  perform private.require_owner_dashboard(p_shop_id);
  result:=public.owner_report_cash_v4(p_shop_id,p_period,p_anchor_date);
  from_date:=nullif(result->'period'->>'from','')::date; to_date:=nullif(result->'period'->>'toExclusive','')::date;
  select coalesce(sum(d.amount_cents::numeric),0),coalesce(sum(d.expected_deposit_cents::numeric),0)
    into custody_actual,custody_expected from public.bank_deposits d join public.shop_sessions s on s.shop_id=d.shop_id and s.id=d.shop_session_id
    where d.shop_id=p_shop_id and d.custody_request_id is not null and (from_date is null or s.business_date>=from_date) and (to_date is null or s.business_date<to_date);
  totals:=result->'metrics'->'totals';
  totals:=jsonb_set(totals,'{depositActualCents}',to_jsonb((coalesce((totals->>'depositActualCents')::numeric,0)-custody_actual)::text),true);
  totals:=jsonb_set(totals,'{depositExpectedCents}',to_jsonb((coalesce((totals->>'depositExpectedCents')::numeric,0)-custody_expected)::text),true);
  totals:=jsonb_set(totals,'{depositVarianceCents}',to_jsonb((coalesce((totals->>'depositVarianceCents')::numeric,0)-(custody_actual-custody_expected))::text),true);
  select coalesce(jsonb_agg(jsonb_set(jsonb_set(jsonb_set(x,'{depositActualCents}',to_jsonb((coalesce((x->>'depositActualCents')::numeric,0)-coalesce(c.amount,0))::text),true),
    '{depositExpectedCents}',to_jsonb((coalesce((x->>'depositExpectedCents')::numeric,0)-coalesce(c.expected,0))::text),true),
    '{depositVarianceCents}',to_jsonb((coalesce((x->>'depositVarianceCents')::numeric,0)-coalesce(c.amount,0)+coalesce(c.expected,0))::text),true)
    order by x->>'businessDate'),'[]'::jsonb) into session_rows
  from jsonb_array_elements(coalesce(result->'metrics'->'sessions','[]'::jsonb)) x
  left join lateral (select sum(d.amount_cents::numeric) amount,sum(d.expected_deposit_cents::numeric) expected from public.bank_deposits d
    join public.shop_sessions s on s.shop_id=d.shop_id and s.id=d.shop_session_id where d.shop_id=p_shop_id and d.custody_request_id is not null
      and s.id=(x->>'sessionId')::uuid) c on true;
  result:=jsonb_set(result,'{metrics,sessions}',session_rows,true);
  result:=jsonb_set(result,'{metrics,totals}',totals,true);
  return result||jsonb_build_object('definitionVersion',5,'custody',jsonb_build_object('cashRemovedFromTillCents',custody_actual::text,
    'bankDeliveryReportedCents',coalesce((select sum(d.amount_cents::numeric) from public.bank_deposits d join public.cash_deposit_events e
      on e.shop_id=d.shop_id and e.request_id=d.custody_request_id and e.event_type='DELIVERY_REPORTED'
      join public.shop_sessions s on s.shop_id=d.shop_id and s.id=d.shop_session_id where d.shop_id=p_shop_id
      and (from_date is null or s.business_date>=from_date) and (to_date is null or s.business_date<to_date)),0)::text,
    'ownerReviewedCents',coalesce((select sum(d.amount_cents::numeric) from public.bank_deposits d join public.cash_deposit_events e
      on e.shop_id=d.shop_id and e.request_id=d.custody_request_id and e.event_type='OWNER_REVIEWED'
      join public.shop_sessions s on s.shop_id=d.shop_id and s.id=d.shop_session_id where d.shop_id=p_shop_id
      and (from_date is null or s.business_date>=from_date) and (to_date is null or s.business_date<to_date)),0)::text,
    'settlementConfirmedCents','0'));
end
$function$;

-- Additive reporting reader: historical deposits stay in the legacy totals; custody
-- handovers are exposed under a separate field and never asserted as settlement.
create or replace function public.owner_cash_summary_v2(p_shop_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare result jsonb; sid uuid; historical jsonb;
begin
  perform private.require_owner_dashboard(p_shop_id);
  result:=public.owner_cash_summary(p_shop_id); sid:=nullif(result->>'sessionId','')::uuid;
  if sid is null then return result||jsonb_build_object('contractVersion',2,'custody',jsonb_build_object('outstandingHandoverCents','0','items','[]'::jsonb)); end if;
  select coalesce(jsonb_agg(jsonb_build_object('depositId',d.id,'recordedAt',d.recorded_at,
    'bankedOn',d.banked_on,'expectedCents',d.expected_deposit_cents::text,'actualCents',d.amount_cents::text,'varianceCents',d.variance_cents::text)
    order by d.recorded_at desc,d.id desc),'[]'::jsonb) into historical
    from public.bank_deposits d where d.shop_id=p_shop_id and d.shop_session_id=sid and d.custody_request_id is null;
  return result||jsonb_build_object('contractVersion',2,'deposits',historical,
    'custody',jsonb_build_object('outstandingHandoverCents',coalesce((select sum(d.amount_cents::numeric) from public.bank_deposits d
      where d.shop_id=p_shop_id and d.shop_session_id=sid and not exists(select 1 from public.cash_deposit_events e
       where e.shop_id=d.shop_id and e.request_id=d.custody_request_id and e.event_type='OWNER_REVIEWED'))::text,'0'),
      'items',public.cash_deposit_custody_v1(p_shop_id)->'items'));
end
$function$;

alter function public.cash_deposit_command(jsonb) owner to postgres;
alter function public.bank_deposit_record(jsonb) owner to postgres;
alter function public.cash_deposit_custody_v1(uuid) owner to postgres;
alter function public.cash_deposit_eligible_custodians_v1(uuid) owner to postgres;
alter function public.owner_cash_summary_v2(uuid) owner to postgres;
alter function public.owner_report_cash_v5(uuid,text,date) owner to postgres;
alter function private.cash_deposit_append_event(uuid,uuid,uuid,text,uuid,public.shop_role,bigint,uuid,uuid,text,text,text,text) owner to postgres;
alter function private.cash_deposit_current_state(uuid,uuid) owner to postgres;
alter function private.guard_cash_deposit_event() owner to postgres;
revoke all on function public.cash_deposit_command(jsonb),public.cash_deposit_custody_v1(uuid),public.cash_deposit_eligible_custodians_v1(uuid),public.owner_cash_summary_v2(uuid),public.owner_report_cash_v5(uuid,text,date) from public,anon,service_role;
grant execute on function public.cash_deposit_command(jsonb),public.cash_deposit_custody_v1(uuid),public.cash_deposit_eligible_custodians_v1(uuid),public.owner_cash_summary_v2(uuid),public.owner_report_cash_v5(uuid,text,date) to authenticated;
revoke all on function private.cash_deposit_append_event(uuid,uuid,uuid,text,uuid,public.shop_role,bigint,uuid,uuid,text,text,text,text),private.cash_deposit_current_state(uuid,uuid),private.guard_cash_deposit_event() from public,anon,authenticated,service_role;
revoke all on function private.guard_cash_deposit_request(),private.guard_cash_custody_deposit(),private.assert_cash_deposit_operation(uuid,uuid),private.check_cash_deposit_operation() from public,anon,authenticated,service_role;

do $postconditions$
begin
  if not has_function_privilege('authenticated','public.bank_deposit_record(jsonb)','execute')
     or not has_function_privilege('authenticated','public.cash_deposit_command(jsonb)','execute')
     or has_function_privilege('anon','public.cash_deposit_command(jsonb)','execute')
     or (select count(*) from public.operation_types where code in ('cash_deposit.request','cash_deposit.decision','cash_deposit.cancel','cash_deposit.delivery_report','cash_deposit.evidence_review'))<>5
     or exists(select 1 from public.operation_types where code in ('cash_deposit.request','cash_deposit.decision','cash_deposit.cancel','cash_deposit.delivery_report','cash_deposit.evidence_review') and (min_payload_version<>1 or max_payload_version<>1))
     or (select count(*) from public.operation_types where code='bank_deposit.record' and min_payload_version=1 and max_payload_version=2)<>1
     or not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.cash_deposit_command(jsonb)'::regprocedure
       and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='v'
       and p.proconfig=array['search_path=""']::text[]
       and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[])
     or not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.cash_deposit_custody_v1(uuid)'::regprocedure
       and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='s'
       and p.proconfig=array['search_path=""']::text[]
       and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[])
     or not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.cash_deposit_eligible_custodians_v1(uuid)'::regprocedure
       and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='s'
       and p.proconfig=array['search_path=""']::text[]
       and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[])
     or not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.owner_cash_summary_v2(uuid)'::regprocedure
       and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='s'
       and p.proconfig=array['search_path=""']::text[]
       and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[])
     or not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.owner_report_cash_v5(uuid,text,date)'::regprocedure
       and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='s'
       and p.proconfig=array['search_path=""','statement_timeout=10s']::text[]
       and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[])
     or not exists(select 1 from pg_catalog.pg_proc p where p.oid='public.bank_deposit_record(jsonb)'::regprocedure
       and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='v'
       and p.proconfig=array['search_path=""']::text[]
       and p.proacl='{postgres=X/postgres,authenticated=X/postgres}'::aclitem[])
     or (select count(*) from (values
       ('private.cash_deposit_append_event(uuid,uuid,uuid,text,uuid,public.shop_role,bigint,uuid,uuid,text,text,text,text)'::regprocedure),
       ('private.cash_deposit_current_state(uuid,uuid)'::regprocedure),
       ('private.guard_cash_deposit_event()'::regprocedure),
       ('private.guard_cash_deposit_request()'::regprocedure),
       ('private.guard_cash_custody_deposit()'::regprocedure),
       ('private.assert_cash_deposit_operation(uuid,uuid)'::regprocedure),
       ('private.check_cash_deposit_operation()'::regprocedure)
     ) expected(oid) join pg_catalog.pg_proc p on p.oid=expected.oid
       where p.proowner='postgres'::regrole::oid and p.prosecdef
         and p.proconfig=array['search_path=""']::text[] and p.proacl='{postgres=X/postgres}'::aclitem[]
         and not has_function_privilege('authenticated',p.oid,'execute')
         and not has_function_privilege('anon',p.oid,'execute')
         and not has_function_privilege('service_role',p.oid,'execute'))<>7
     or (select count(*) from pg_catalog.pg_trigger t where t.tgrelid in
       ('public.cash_deposit_requests'::regclass,'public.cash_deposit_events'::regclass,'public.bank_deposits'::regclass,'public.operations'::regclass)
       and t.tgname in ('cash_deposit_requests_guard','cash_deposit_events_guard','bank_deposits_custody_guard',
         'cash_deposit_operation_guard_from_operation','cash_deposit_operation_guard_from_request',
         'cash_deposit_operation_guard_from_event','cash_deposit_events_no_truncate','cash_deposit_requests_no_mutation',
         'cash_deposit_requests_no_truncate') and t.tgenabled<>'D')<>9
     or not exists(select 1 from pg_catalog.pg_proc p where p.oid='private.assert_custody_open()'::regprocedure
       and p.proowner='postgres'::regrole::oid and p.prosecdef and p.provolatile='v'
       and p.proconfig=array['search_path=""']::text[] and p.proacl='{postgres=X/postgres}'::aclitem[])
     or not exists(select 1 from pg_catalog.pg_proc p where p.oid='private.operation_execution_policy(text,integer)'::regprocedure
       and p.proowner='postgres'::regrole::oid and not p.prosecdef and p.provolatile='i'
       and p.proconfig=array['search_path=""']::text[] and p.proacl='{postgres=X/postgres}'::aclitem[])
     or not rcss_resolution.resolution_boundary_intact()
     or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'sprint_3e_cash_custody_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13_3_capabilities();
  perform private.assert_sprint13c_capabilities();
  perform private.assert_sprint13_2a_capabilities();
end
$postconditions$;

commit;
