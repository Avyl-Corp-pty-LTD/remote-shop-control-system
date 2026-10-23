begin;

do $preflight$
begin
  if current_user <> 'postgres'
     or not (select rolcreaterole from pg_catalog.pg_roles where rolname = current_user)
     or current_setting('server_version_num')::integer < 160000
     or pg_catalog.to_regrole('rcss_resolution_writer') is not null
     or pg_catalog.to_regnamespace('rcss_resolution') is not null then
    raise exception 'rcss_resolution_preexisting_object_or_unsupported_platform';
  end if;
end
$preflight$;

create role rcss_resolution_writer nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant rcss_resolution_writer to postgres with inherit false, set true;

create schema rcss_resolution authorization postgres;
revoke all on schema rcss_resolution from public;
grant usage on schema rcss_resolution to rcss_resolution_writer;

-- C-4-PG17-1: PostgreSQL 17 emits a creator ADMIN row from supabase_admin,
-- then the explicit SET-only grant from postgres. Pin both rows and effective
-- SET/USAGE semantics. This helper is internal to the postgres-owned boundary.
create function rcss_resolution.writer_membership_shape(target_writer oid)
returns boolean
language sql stable security definer set search_path=''
as $function$
  with expected(roleid,member,grantor,admin_option,inherit_option,set_option) as (
    select target_writer, 'postgres'::regrole::oid, 'supabase_admin'::regrole::oid, true, false, false
    union all
    select target_writer, 'postgres'::regrole::oid, 'postgres'::regrole::oid, false, false, true
  ), actual as (
    select m.roleid,m.member,m.grantor,m.admin_option,m.inherit_option,m.set_option
      from pg_catalog.pg_auth_members m
     where m.roleid=target_writer or m.member=target_writer
  )
  select exists(select 1 from pg_catalog.pg_roles r where r.oid=target_writer
      and r.rolname='rcss_resolution_writer'
      and not r.rolcanlogin and not r.rolsuper and not r.rolcreatedb
      and not r.rolcreaterole and not r.rolreplication and not r.rolbypassrls
      and not r.rolinherit)
     and (select count(*)=2 from actual)
     and not exists((select * from actual except all select * from expected)
                    union all
                    (select * from expected except all select * from actual))
     and pg_catalog.pg_has_role('postgres',target_writer,'SET')
     and not pg_catalog.pg_has_role('postgres',target_writer,'USAGE')
     and not exists(select 1 from pg_catalog.pg_roles r
       where r.oid<>target_writer and
         (pg_catalog.pg_has_role(target_writer,r.oid,'SET')
          or pg_catalog.pg_has_role(target_writer,r.oid,'USAGE')))
$function$;
revoke all on function rcss_resolution.writer_membership_shape(oid) from public,anon,authenticated,service_role;

create function rcss_resolution.assert_writer_membership_shape()
returns void language plpgsql stable security definer set search_path=''
as $function$
begin
  if not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'rcss_resolution_writer_membership_graph_invalid' using errcode='P0001';
  end if;
end
$function$;
revoke all on function rcss_resolution.assert_writer_membership_shape() from public,anon,authenticated,service_role;
select rcss_resolution.assert_writer_membership_shape();

create table rcss_resolution.local_recovery_claims (
  shop_id uuid not null,
  id uuid not null,
  device_id uuid not null,
  original_operation_id uuid not null,
  original_local_sequence bigint not null check(original_local_sequence between 1 and 9007199254740991),
  claimed_actor_user_id uuid not null references auth.users(id) on delete restrict,
  claimed_actor_membership_id uuid,
  operation_type text not null,
  payload_version integer not null check(payload_version>=1),
  claimed_session_id uuid not null,
  claimed_client_created_at timestamptz not null,
  device_recovery_code text not null check(device_recovery_code ~ '^[A-Z0-9]{4,12}(-[A-Z0-9]{4,12}){1,3}$'),
  envelope_hash bytea not null check(octet_length(envelope_hash)=32),
  parse_status text not null check(parse_status in ('parsed','unparseable')),
  actor_provenance_status text not null check(actor_provenance_status in ('enrollment_verified','enrollment_unproven')),
  submit_operation_id uuid not null,
  submit_session_id uuid not null,
  submitted_by uuid not null references auth.users(id) on delete restrict,
  submitted_role public.shop_role not null check(submitted_role in ('owner','worker')),
  recorded_at timestamptz not null default clock_timestamp(),
  creation_xid xid8 not null default pg_current_xact_id(),
  semantic_hash bytea,
  primary key(shop_id,id),
  unique(shop_id,device_id,original_operation_id),
  unique(shop_id,device_id,original_local_sequence),
  unique(shop_id,submit_operation_id),
  foreign key(shop_id,device_id) references public.devices(shop_id,id) on delete restrict,
  foreign key(shop_id,claimed_actor_membership_id) references public.shop_memberships(shop_id,id) on delete restrict,
  foreign key(shop_id,submit_operation_id,submit_session_id,submitted_by,submitted_role)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id,actor_role) on delete restrict,
  check((parse_status='parsed')=(semantic_hash is not null))
);

create table rcss_resolution.local_recovery_claim_payloads (
  shop_id uuid not null,
  claim_id uuid not null,
  payload jsonb not null check(pg_column_size(payload)<=131072),
  creation_xid xid8 not null default pg_current_xact_id(),
  primary key(shop_id,claim_id),
  foreign key(shop_id,claim_id) references rcss_resolution.local_recovery_claims(shop_id,id) on delete restrict
);

create table rcss_resolution.resolution_records (
  shop_id uuid not null,
  id uuid not null,
  subject_kind text not null check(subject_kind in ('operation','local_claim')),
  subject_operation_id uuid,
  subject_claim_id uuid,
  subject_id uuid generated always as (coalesce(subject_operation_id,subject_claim_id)) stored,
  seq integer not null check(seq>=1),
  record_kind text not null check(record_kind in ('verify','acknowledge','withdraw')),
  reason_code text not null,
  classifier_version text not null check(classifier_version='rcss.resolution.exposure.v1'),
  operation_id uuid not null,
  session_id uuid not null,
  actor_user_id uuid not null,
  actor_role public.shop_role not null check(actor_role='owner'),
  exposure_fingerprint bytea not null check(octet_length(exposure_fingerprint)=32),
  closes_subject boolean not null,
  ack_active boolean not null,
  recorded_at timestamptz not null default clock_timestamp(),
  creation_xid xid8 not null default pg_current_xact_id(),
  supersedes_record_id uuid,
  supersedes_seq integer,
  ack_reason_code text,
  ack_set_by_record_id uuid,
  note text check(note is null or char_length(note)<=200),
  primary key(shop_id,id),
  unique(shop_id,subject_kind,subject_id,seq),
  unique(shop_id,operation_id),
  unique(shop_id,id,subject_kind,subject_id,seq),
  unique(shop_id,id,creation_xid),
  foreign key(shop_id,subject_operation_id) references public.operations(shop_id,operation_id) on delete restrict,
  foreign key(shop_id,subject_claim_id) references rcss_resolution.local_recovery_claims(shop_id,id) on delete restrict,
  foreign key(shop_id,operation_id,session_id,actor_user_id,actor_role)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id,actor_role) on delete restrict,
  foreign key(shop_id,supersedes_record_id,subject_kind,subject_id,supersedes_seq)
    references rcss_resolution.resolution_records(shop_id,id,subject_kind,subject_id,seq) on delete restrict,
  foreign key(shop_id,ack_set_by_record_id) references rcss_resolution.resolution_records(shop_id,id) on delete restrict,
  check(num_nonnulls(subject_operation_id,subject_claim_id)=1),
  check((subject_kind='operation')=(subject_operation_id is not null)),
  check((seq=1)=(supersedes_record_id is null)),
  check(num_nulls(supersedes_record_id,supersedes_seq) in (0,2)),
  check(supersedes_seq is null or supersedes_seq=seq-1),
  check(ack_active=(ack_reason_code is not null)),
  check(ack_active=(ack_set_by_record_id is not null)),
  check(record_kind<>'withdraw' or not ack_active),
  check(record_kind<>'acknowledge' or (ack_active and ack_set_by_record_id=id)),
  check(record_kind<>'verify' or note is null),
  check((record_kind='verify' and reason_code in ('initial_review','recheck_after_count_decision','recheck_after_new_operation','recheck_other'))
     or (record_kind='acknowledge' and reason_code in ('investigated_cause_unknown','owner_believes_effect_occurred','owner_believes_effect_did_not_occur','corrected_by_separate_command','awaiting_external_information','other_reviewed'))
     or (record_kind='withdraw' and reason_code in ('acknowledgement_entered_in_error','new_information')))
);
create unique index resolution_records_one_successor on rcss_resolution.resolution_records(shop_id,supersedes_record_id) where supersedes_record_id is not null;
create index resolution_records_operation_latest on rcss_resolution.resolution_records(shop_id,subject_operation_id,seq desc) where subject_operation_id is not null;
create index resolution_records_claim_latest on rcss_resolution.resolution_records(shop_id,subject_claim_id,seq desc) where subject_claim_id is not null;

create table rcss_resolution.resolution_dispositions (
  shop_id uuid not null,
  record_id uuid not null,
  line_no smallint not null check(line_no between 1 and 400),
  domain text not null check(domain in ('none','unknown','integrity','cash','external_payment','credit_receivable','goods','service')),
  product_id uuid,
  tier text not null check(tier in ('verified','acknowledged','unresolved')),
  code text not null,
  classification_code text not null,
  derivation_status text not null,
  proof_count_id uuid,
  proof_decision_line_id uuid,
  proof_decision_operation_id uuid,
  proof_movement_id uuid,
  proof_operation_id uuid,
  claimed_amount_cents bigint,
  claimed_quantity numeric(14,3),
  detail text,
  creation_xid xid8 not null default pg_current_xact_id(),
  primary key(shop_id,record_id,line_no),
  foreign key(shop_id,record_id,creation_xid) references rcss_resolution.resolution_records(shop_id,id,creation_xid) on delete restrict,
  foreign key(shop_id,proof_count_id) references public.stock_counts(shop_id,id) on delete restrict,
  foreign key(shop_id,proof_decision_line_id) references public.stock_reconciliation_decision_lines(shop_id,id) on delete restrict,
  foreign key(shop_id,proof_operation_id) references public.operations(shop_id,operation_id) on delete restrict,
  foreign key(shop_id,proof_decision_operation_id) references public.operations(shop_id,operation_id) on delete restrict,
  foreign key(proof_movement_id) references public.inventory_movements(id) on delete restrict,
  foreign key(product_id,shop_id) references public.products(id,shop_id) on delete restrict,
  check((domain in ('goods','service'))=(product_id is not null)),
  check((tier='verified')=(code in ('no_external_effect_by_type','represented_by_count_adjustment','claim_matches_accepted_operation'))),
  check(code<>'no_external_effect_by_type' or domain='none'),
  check(code<>'represented_by_count_adjustment' or (domain='goods' and proof_count_id is not null and proof_decision_line_id is not null and proof_decision_operation_id is not null and proof_movement_id is not null)),
  check(domain not in ('cash','external_payment','credit_receivable','service','unknown','integrity') or code not in ('represented_by_count_adjustment','no_external_effect_by_type')),
  check((tier='acknowledged')=(code='owner_acknowledged')),
  check(tier='acknowledged' or classification_code=code),
  check((code in ('claim_matches_accepted_operation','claim_tracked_by_operation','canonical_operation_not_terminal',
    'operation_id_held_by_different_operation','device_sequence_held_by_different_operation'))=(proof_operation_id is not null)),
  check((detail is not null)=(code='no_valid_approved_count_decision'))
);
create unique index resolution_dispositions_subject_domain_product on rcss_resolution.resolution_dispositions
  (shop_id,record_id,domain,(coalesce(product_id,'00000000-0000-0000-0000-000000000000'::uuid)));

create table rcss_resolution.resolution_links (
  shop_id uuid not null,
  record_id uuid not null,
  linked_operation_id uuid not null,
  creation_xid xid8 not null default pg_current_xact_id(),
  primary key(shop_id,record_id,linked_operation_id),
  foreign key(shop_id,record_id,creation_xid) references rcss_resolution.resolution_records(shop_id,id,creation_xid) on delete restrict,
  foreign key(shop_id,linked_operation_id) references public.operations(shop_id,operation_id) on delete restrict
);

-- R3: derive late-sale/count outcomes from the frozen Sprint 11 count ledger.
-- Counts can establish a stock discrepancy; only an accepted, complete
-- reconciliation decision and its immutable movement can represent a sale.
create function rcss_resolution.resolution_goods_count_disposition(
  p_shop uuid,p_operation uuid,p_product uuid
) returns table(
  code text,detail text,proof_count_id uuid,proof_decision_line_id uuid,
  proof_decision_operation_id uuid,proof_movement_id uuid
) language sql stable security definer set search_path=''
as $function$
  with subject as (
    select o.shop_session_id,s.session_ordinal as operation_session_ordinal
      from public.operations o left join public.shop_sessions s
        on s.shop_id=o.shop_id and s.id=o.shop_session_id
     where o.shop_id=p_shop and o.operation_id=p_operation and o.operation_type='sale.create'
  ), candidates as (
    select c.id as count_id,c.shop_count_ordinal,cs.session_ordinal,
      l.difference,private.stock_count_line_decision_state(p_shop,c.id,p_product) as decision_state,
      dl.id as decision_line_id,decision_op.operation_id as decision_operation_id,dl.approved_delta,
      decision_op.state as decision_operation_state,
      m.id as movement_id,
      case
        when (s.operation_session_ordinal is null or cs.session_ordinal is null) then 'session_order_unknown'
        when dox.session_ordinal is not null and dox.session_ordinal<s.operation_session_ordinal then 'no_later_count'
        when l.difference=0 then 'zero_difference_no_inference'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='pending' then 'count_decision_pending'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='rejected' then 'no_valid_approved_count_decision'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='superseded_undecided' then 'no_valid_approved_count_decision'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='approved'
          and dl.decision='approve' and dl.approved_delta is not null and dl.approved_delta<>0
          and decision_op.state='accepted' and m.id is not null then 'represented_by_count_adjustment'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='approved' then 'count_evidence_incomplete'
        else 'count_decision_pending'
      end as outcome,
      case when private.stock_count_line_decision_state(p_shop,c.id,p_product)='no_valid_approved_count_decision'
        then private.stock_count_line_decision_state(p_shop,c.id,p_product)
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='rejected' then 'rejected'
        when private.stock_count_line_decision_state(p_shop,c.id,p_product)='superseded_undecided' then 'superseded_undecided'
        else null end as detail_value
    from subject s
    join public.stock_counts c on c.shop_id=p_shop and c.validity='valid'
    join public.shop_sessions cs on cs.shop_id=c.shop_id and cs.id=c.shop_session_id
    join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id and l.product_id=p_product
    left join public.stock_reconciliation_decision_lines dl
      on dl.shop_id=l.shop_id and dl.count_id=l.count_id and dl.product_id=l.product_id
    left join public.stock_reconciliation_decisions d
      on d.shop_id=dl.shop_id and d.id=dl.decision_id
    left join public.operations decision_op
      on decision_op.shop_id=d.shop_id and decision_op.operation_id=d.operation_id and decision_op.operation_type='stock.reconciliation_decide'
    left join public.shop_sessions dox on dox.shop_id=decision_op.shop_id and dox.id=decision_op.shop_session_id
    left join public.inventory_movements m
      on m.shop_id=dl.shop_id and m.reconciliation_line_id=dl.id and m.product_id=dl.product_id
        and m.movement_type='count_adjustment'
    where s.operation_session_ordinal is null or cs.session_ordinal is null
       or s.operation_session_ordinal<=cs.session_ordinal
  ), ranked as (
    select c.*,case outcome
      when 'represented_by_count_adjustment' then 1
      when 'session_order_unknown' then 2
      when 'count_decision_pending' then 3
      when 'count_evidence_incomplete' then 4
      when 'no_valid_approved_count_decision' then 5
      when 'zero_difference_no_inference' then 6
      else 7 end as precedence
    from candidates c
  )
  select r.outcome,r.detail_value,
    case when r.outcome='represented_by_count_adjustment' then r.count_id end,
    case when r.outcome='represented_by_count_adjustment' then r.decision_line_id end,
    case when r.outcome='represented_by_count_adjustment' then r.decision_operation_id end,
    case when r.outcome='represented_by_count_adjustment' then r.movement_id end
  from (select * from ranked order by precedence,shop_count_ordinal limit 1) r
  union all
  select 'no_later_count',null,null,null,null,null
   where exists(select 1 from subject) and not exists(select 1 from candidates)
$function$;
revoke all on function rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function rcss_resolution.resolution_goods_count_disposition(uuid,uuid,uuid) to rcss_resolution_writer;

do $acl$
declare t text;
begin
  foreach t in array array['local_recovery_claims','local_recovery_claim_payloads','resolution_records','resolution_dispositions','resolution_links'] loop
    execute format('revoke all on table rcss_resolution.%I from public, anon, authenticated, service_role',t);
    execute format('grant insert on table rcss_resolution.%I to rcss_resolution_writer',t);
    execute format('alter table rcss_resolution.%I enable row level security',t);
    execute format('alter table rcss_resolution.%I force row level security',t);
    execute format('create policy %I on rcss_resolution.%I for insert to rcss_resolution_writer with check (true)',t||'_writer_insert',t);
  end loop;
end
$acl$;

commit;
