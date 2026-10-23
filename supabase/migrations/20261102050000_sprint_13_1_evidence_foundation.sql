begin;

-- Narrow additive keys: each lets evidence bind one subject to its complete
-- canonical provenance tuple without copying an accounting fact.
alter table public.sale_amendments add constraint sale_amendments_evidence_provenance_unique
  unique (shop_id,id,operation_id,event_session_id,actor_user_id,actor_role);
alter table public.bank_deposits add constraint bank_deposits_evidence_provenance_unique
  unique (shop_id,id,operation_id,shop_session_id,actor_user_id);
alter table public.purchases add constraint purchases_evidence_provenance_unique
  unique (shop_id,id,operation_id,shop_session_id,actor_user_id);
alter table public.receipts add constraint receipts_evidence_provenance_unique
  unique (shop_id,id,operation_id,shop_session_id,actor_user_id);
alter table public.shop_memberships add constraint shop_memberships_evidence_provenance_unique
  unique (shop_id,id,user_id,role);

create table private.evidence_kind_registry (
  kind_code text not null check (kind_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  kind_version integer not null check (kind_version > 0),
  canonical_subject_type text not null check (canonical_subject_type in
    ('operation','sale_amendment','bank_deposit','purchase','receipt')),
  allowed_operation_types text[] not null,
  review_policy text not null check (review_policy='acceptance_not_required_rejection_excludes'),
  evidence_set_semantics text not null check (evidence_set_semantics='all_eligible_items'),
  content_policy_ref text not null check (content_policy_ref='jpeg_png_pdf_basic_v1'),
  requires_supplier_identity boolean not null,
  enabled_for_intent boolean not null,
  primary key (kind_code,kind_version),
  unique (kind_code,kind_version,canonical_subject_type)
);

insert into private.evidence_kind_registry
  (kind_code,kind_version,canonical_subject_type,allowed_operation_types,review_policy,
   evidence_set_semantics,content_policy_ref,requires_supplier_identity,enabled_for_intent)
values
  ('correction_support',1,'sale_amendment',array['sale.correct'],'acceptance_not_required_rejection_excludes','all_eligible_items','jpeg_png_pdf_basic_v1',false,true),
  ('deposit_slip',1,'bank_deposit',array['bank_deposit.record'],'acceptance_not_required_rejection_excludes','all_eligible_items','jpeg_png_pdf_basic_v1',false,true),
  ('supplier_invoice',1,'purchase',array['purchase.record'],'acceptance_not_required_rejection_excludes','all_eligible_items','jpeg_png_pdf_basic_v1',true,true),
  ('supplier_receipt',1,'receipt',array['purchase.receive'],'acceptance_not_required_rejection_excludes','all_eligible_items','jpeg_png_pdf_basic_v1',true,true),
  ('operation_resolution_support',1,'operation',array[]::text[],'acceptance_not_required_rejection_excludes','all_eligible_items','jpeg_png_pdf_basic_v1',false,false);

create function private.reject_evidence_immutable_mutation()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  raise exception 'evidence registry and history are append-only' using errcode='23514';
end;
$function$;
create trigger evidence_kind_registry_immutable before update or delete on private.evidence_kind_registry
for each row execute function private.reject_evidence_immutable_mutation();
create trigger evidence_kind_registry_no_truncate before truncate on private.evidence_kind_registry
for each statement execute function private.reject_evidence_immutable_mutation();

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('shop-evidence','shop-evidence',false,8388608,array['image/jpeg','image/png','application/pdf'])
on conflict (id) do nothing;

do $bucket_check$
begin
  if not exists (
    select 1 from storage.buckets b where b.id='shop-evidence' and b.name='shop-evidence'
      and b.public is false and b.file_size_limit=8388608
      and b.allowed_mime_types @> array['image/jpeg','image/png','application/pdf']
      and array_length(b.allowed_mime_types,1)=3
  ) then raise exception 'evidence_bucket_configuration_invalid'; end if;
end
$bucket_check$;

create table private.evidence_records (
  evidence_id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete restrict,
  uploader_user_id uuid not null references auth.users(id) on delete restrict,
  uploader_role_snapshot public.shop_role not null,
  uploader_membership_id uuid not null,
  request_id uuid not null,
  kind_code text not null,
  kind_version integer not null,
  operation_id uuid not null,
  event_session_id uuid,
  shop_session_id uuid,
  source_actor_user_id uuid not null references auth.users(id) on delete restrict,
  source_actor_role public.shop_role,
  operation_subject_id uuid,
  sale_amendment_subject_id uuid,
  bank_deposit_subject_id uuid,
  purchase_subject_id uuid,
  receipt_subject_id uuid,
  canonical_subject_type text generated always as (
    case
      when operation_subject_id is not null then 'operation'
      when sale_amendment_subject_id is not null then 'sale_amendment'
      when bank_deposit_subject_id is not null then 'bank_deposit'
      when purchase_subject_id is not null then 'purchase'
      when receipt_subject_id is not null then 'receipt'
    end
  ) stored,
  bucket_id text not null default 'shop-evidence' check (bucket_id='shop-evidence'),
  object_uuid uuid not null default gen_random_uuid(),
  object_path text not null,
  state text not null default 'PENDING_UPLOAD' check
    (state in ('PENDING_UPLOAD','COMMITTED','EXPIRED','INVALID','REVOKED')),
  transition_seq integer not null default 0 check (transition_seq >= 0),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  committed_at timestamptz,
  finalizer_version text,
  storage_object_id uuid,
  storage_owner uuid,
  storage_owner_id text,
  storage_version text,
  storage_etag text,
  verified_size bigint,
  declared_content_type text,
  detected_content_type text,
  verified_sha256 bytea,
  constraint evidence_request_idempotency_unique unique (shop_id,uploader_user_id,request_id),
  constraint evidence_object_path_unique unique (bucket_id,object_path),
  constraint evidence_id_shop_unique unique (shop_id,evidence_id),
  constraint evidence_server_object_path_check check
    (object_path='v1/'||shop_id::text||'/'||evidence_id::text||'/'||object_uuid::text),
  constraint evidence_kind_subject_fkey foreign key (kind_code,kind_version,canonical_subject_type)
    references private.evidence_kind_registry(kind_code,kind_version,canonical_subject_type) on delete restrict,
  constraint evidence_uploader_membership_fkey foreign key
    (shop_id,uploader_membership_id,uploader_user_id,uploader_role_snapshot)
    references public.shop_memberships(shop_id,id,user_id,role) on delete restrict,
  constraint evidence_operation_fkey foreign key (shop_id,operation_id)
    references public.operations(shop_id,operation_id) on delete restrict,
  constraint evidence_subject_one_of_check check
    (num_nonnulls(operation_subject_id,sale_amendment_subject_id,bank_deposit_subject_id,purchase_subject_id,receipt_subject_id)=1),
  constraint evidence_subject_provenance_completeness_check check (
    (canonical_subject_type='sale_amendment' and sale_amendment_subject_id is not null
      and operation_id is not null and event_session_id is not null and shop_session_id is null
      and source_actor_user_id is not null and source_actor_role is not null)
    or (canonical_subject_type='bank_deposit' and bank_deposit_subject_id is not null
      and operation_id is not null and event_session_id is null and shop_session_id is not null
      and source_actor_user_id is not null and source_actor_role is null)
    or (canonical_subject_type='purchase' and purchase_subject_id is not null
      and operation_id is not null and event_session_id is null and shop_session_id is not null
      and source_actor_user_id is not null and source_actor_role is null)
    or (canonical_subject_type='receipt' and receipt_subject_id is not null
      and operation_id is not null and event_session_id is null and shop_session_id is not null
      and source_actor_user_id is not null and source_actor_role is null)
    or (canonical_subject_type='operation' and operation_subject_id is not null
      and operation_subject_id=operation_id and event_session_id is null and shop_session_id is not null
      and source_actor_user_id is not null and source_actor_role is not null)
  ),
  constraint evidence_sale_amendment_provenance_fkey foreign key
    (shop_id,sale_amendment_subject_id,operation_id,event_session_id,source_actor_user_id,source_actor_role)
    references public.sale_amendments(shop_id,id,operation_id,event_session_id,actor_user_id,actor_role) on delete restrict,
  constraint evidence_bank_deposit_provenance_fkey foreign key
    (shop_id,bank_deposit_subject_id,operation_id,shop_session_id,source_actor_user_id)
    references public.bank_deposits(shop_id,id,operation_id,shop_session_id,actor_user_id) on delete restrict,
  constraint evidence_purchase_provenance_fkey foreign key
    (shop_id,purchase_subject_id,operation_id,shop_session_id,source_actor_user_id)
    references public.purchases(shop_id,id,operation_id,shop_session_id,actor_user_id) on delete restrict,
  constraint evidence_receipt_provenance_fkey foreign key
    (shop_id,receipt_subject_id,operation_id,shop_session_id,source_actor_user_id)
    references public.receipts(shop_id,id,operation_id,shop_session_id,actor_user_id) on delete restrict,
  constraint evidence_operation_provenance_fkey foreign key
    (shop_id,operation_subject_id,shop_session_id,source_actor_user_id,source_actor_role)
    references public.operations(shop_id,operation_id,shop_session_id,actor_user_id,actor_role) on delete restrict,
  constraint evidence_expiry_shape_check check (expires_at=created_at+interval '30 minutes'),
  constraint evidence_committed_identity_check check (
    (state in ('COMMITTED','REVOKED') and committed_at is not null and finalizer_version is not null
      and storage_object_id is not null and storage_owner is not null and storage_owner_id is not null
      and storage_version is not null and storage_etag is not null and verified_size is not null
      and verified_size between 1 and 8388608 and declared_content_type is not null
      and declared_content_type in ('image/jpeg','image/png','application/pdf')
      and detected_content_type is not null and detected_content_type=declared_content_type
      and verified_sha256 is not null and octet_length(verified_sha256)=32)
    or (state in ('PENDING_UPLOAD','EXPIRED','INVALID') and committed_at is null and finalizer_version is null
      and storage_object_id is null and storage_owner is null and storage_owner_id is null
      and storage_version is null and storage_etag is null and verified_size is null
      and declared_content_type is null and detected_content_type is null and verified_sha256 is null)
  )
);

create index evidence_records_shop_operation_kind_idx
  on private.evidence_records(shop_id,operation_id,kind_code,kind_version,evidence_id);
create index evidence_records_pending_expiry_idx
  on private.evidence_records(expires_at,evidence_id) where state='PENDING_UPLOAD';

create table private.evidence_state_transitions (
  evidence_id uuid not null,
  transition_seq integer not null check (transition_seq > 0),
  from_state text not null check (from_state in ('PENDING_UPLOAD','COMMITTED')),
  to_state text not null check (to_state in ('COMMITTED','EXPIRED','INVALID','REVOKED')),
  actor_kind text not null check (actor_kind in ('user','service','system')),
  actor_user_id uuid references auth.users(id) on delete restrict,
  reason_code text not null check (reason_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  finalizer_version text,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (evidence_id,transition_seq),
  foreign key (evidence_id) references private.evidence_records(evidence_id) on delete restrict,
  constraint evidence_transition_edge_check check
    ((from_state='PENDING_UPLOAD' and to_state in ('COMMITTED','EXPIRED','INVALID'))
      or (from_state='COMMITTED' and to_state='REVOKED')),
  constraint evidence_transition_actor_shape check
    ((actor_kind='user' and actor_user_id is not null) or (actor_kind in ('service','system') and actor_user_id is null))
);

create table private.evidence_reviews (
  evidence_id uuid not null,
  review_seq integer not null check (review_seq > 0),
  reviewer_user_id uuid not null references auth.users(id) on delete restrict,
  decision text not null check (decision in ('ACCEPTED','REJECTED')),
  reason_code text not null check (reason_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (evidence_id,review_seq),
  foreign key (evidence_id) references private.evidence_records(evidence_id) on delete restrict
);

create table private.evidence_access_handle_audit (
  id bigint generated always as identity primary key,
  evidence_id uuid not null references private.evidence_records(evidence_id) on delete restrict,
  reader_user_id uuid not null references auth.users(id) on delete restrict,
  reader_membership_id uuid not null references public.shop_memberships(id) on delete restrict,
  issued_at timestamptz not null default clock_timestamp()
);

create trigger evidence_state_transitions_append_only before update or delete on private.evidence_state_transitions
for each row execute function private.reject_evidence_immutable_mutation();
create trigger evidence_state_transitions_no_truncate before truncate on private.evidence_state_transitions
for each statement execute function private.reject_evidence_immutable_mutation();
create trigger evidence_reviews_append_only before update or delete on private.evidence_reviews
for each row execute function private.reject_evidence_immutable_mutation();
create trigger evidence_reviews_no_truncate before truncate on private.evidence_reviews
for each statement execute function private.reject_evidence_immutable_mutation();
create trigger evidence_access_handle_audit_append_only before update or delete on private.evidence_access_handle_audit
for each row execute function private.reject_evidence_immutable_mutation();
create trigger evidence_access_handle_audit_no_truncate before truncate on private.evidence_access_handle_audit
for each statement execute function private.reject_evidence_immutable_mutation();

create function private.guard_evidence_record_write()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare write_kind text;
begin
  write_kind:=current_setting('avyl.evidence_write',true);
  if tg_op='INSERT' then
    if write_kind is distinct from 'intent' or new.state<>'PENDING_UPLOAD' or new.transition_seq<>0
      or new.committed_at is not null or new.expires_at<>new.created_at+interval '30 minutes' then
      raise exception 'evidence intent insert is RPC controlled' using errcode='42501';
    end if;
    return new;
  end if;
  if tg_op='DELETE' then raise exception 'evidence metadata cannot be deleted' using errcode='23514'; end if;
  if row(new.evidence_id,new.shop_id,new.uploader_user_id,new.uploader_role_snapshot,new.uploader_membership_id,
      new.request_id,new.kind_code,new.kind_version,new.operation_id,new.event_session_id,new.shop_session_id,
      new.source_actor_user_id,new.source_actor_role,new.operation_subject_id,new.sale_amendment_subject_id,
      new.bank_deposit_subject_id,new.purchase_subject_id,new.receipt_subject_id,
      new.bucket_id,new.object_uuid,new.object_path,new.created_at,new.expires_at)
     is distinct from
     row(old.evidence_id,old.shop_id,old.uploader_user_id,old.uploader_role_snapshot,old.uploader_membership_id,
      old.request_id,old.kind_code,old.kind_version,old.operation_id,old.event_session_id,old.shop_session_id,
      old.source_actor_user_id,old.source_actor_role,old.operation_subject_id,old.sale_amendment_subject_id,
      old.bank_deposit_subject_id,old.purchase_subject_id,old.receipt_subject_id,
      old.bucket_id,old.object_uuid,old.object_path,old.created_at,old.expires_at) then
    raise exception 'evidence binding and object path are immutable' using errcode='23514';
  end if;
  if old.state='COMMITTED' and row(new.committed_at,new.finalizer_version,new.storage_object_id,new.storage_owner,
      new.storage_owner_id,new.storage_version,new.storage_etag,new.verified_size,new.declared_content_type,
      new.detected_content_type,new.verified_sha256)
    is distinct from
     row(old.committed_at,old.finalizer_version,old.storage_object_id,old.storage_owner,
      old.storage_owner_id,old.storage_version,old.storage_etag,old.verified_size,old.declared_content_type,
      old.detected_content_type,old.verified_sha256) then
    raise exception 'committed evidence identity is immutable' using errcode='23514';
  end if;
  if new.state is not distinct from old.state or new.transition_seq<>old.transition_seq+1 then
    raise exception 'evidence writes must be one guarded lifecycle transition' using errcode='23514';
  end if;
  if not ((old.state='PENDING_UPLOAD' and new.state in ('COMMITTED','EXPIRED','INVALID'))
      or (old.state='COMMITTED' and new.state='REVOKED')) then
    raise exception 'evidence lifecycle edge is not allowed' using errcode='23514';
  end if;
  if new.state='COMMITTED' then
    if write_kind is distinct from 'finalize' or old.expires_at<=clock_timestamp()
      or new.committed_at is null or new.finalizer_version is null
      or new.storage_object_id is null or new.storage_owner is null or new.storage_owner_id is null
      or new.storage_version is null or new.storage_etag is null or new.verified_size is null
      or new.declared_content_type is null or new.detected_content_type is null or new.verified_sha256 is null then
      raise exception 'evidence commit observations are incomplete or expired' using errcode='23514';
    end if;
  elsif new.state='EXPIRED' then
    if write_kind is distinct from 'expire' or old.expires_at>clock_timestamp() then
      raise exception 'only due evidence intents may expire' using errcode='23514';
    end if;
  elsif new.state='INVALID' then
    if write_kind is distinct from 'invalidate' then
      raise exception 'evidence invalidation is finalizer controlled' using errcode='42501';
    end if;
  elsif new.state='REVOKED' and write_kind is distinct from 'revoke' then
    raise exception 'evidence revocation is Owner controlled' using errcode='42501';
  end if;
  return new;
end;
$function$;
create trigger evidence_records_guard before insert or update or delete on private.evidence_records
for each row execute function private.guard_evidence_record_write();
create trigger evidence_records_no_truncate before truncate on private.evidence_records
for each statement execute function private.reject_evidence_immutable_mutation();

create function private.append_evidence_state_transition()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare write_kind text; actor_kind_value text; actor_user uuid; reason_value text; finalizer_value text;
begin
  write_kind:=current_setting('avyl.evidence_write',true);
  actor_user:=nullif(current_setting('avyl.evidence_actor_user_id',true),'')::uuid;
  reason_value:=current_setting('avyl.evidence_reason_code',true);
  finalizer_value:=nullif(current_setting('avyl.evidence_finalizer_version',true),'');
  actor_kind_value:=case write_kind when 'revoke' then 'user' when 'finalize' then 'service'
    when 'invalidate' then 'service' when 'expire' then 'system' end;
  if actor_kind_value is null or reason_value !~ '^[a-z][a-z0-9_]{1,63}$' then
    raise exception 'evidence transition provenance is missing' using errcode='23514';
  end if;
  insert into private.evidence_state_transitions
    (evidence_id,transition_seq,from_state,to_state,actor_kind,actor_user_id,reason_code,finalizer_version)
  values (new.evidence_id,new.transition_seq,old.state,new.state,actor_kind_value,actor_user,reason_value,finalizer_value);
  return new;
end;
$function$;
create trigger evidence_records_transition_history after update of state on private.evidence_records
for each row when (old.state is distinct from new.state)
execute function private.append_evidence_state_transition();

create function private.guard_evidence_review_write()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare expected_seq integer;
begin
  if tg_op<>'INSERT' or current_setting('avyl.evidence_review',true) is distinct from new.evidence_id::text||':'||new.reviewer_user_id::text
    or auth.uid() is distinct from new.reviewer_user_id then
    raise exception 'evidence reviews are Owner RPC controlled and append-only' using errcode='42501';
  end if;
  select coalesce(max(r.review_seq),0)+1 into expected_seq from private.evidence_reviews r where r.evidence_id=new.evidence_id;
  if new.review_seq<>expected_seq then raise exception 'evidence review sequence conflict' using errcode='23514'; end if;
  return new;
end;
$function$;
create trigger evidence_reviews_guard before insert or update or delete on private.evidence_reviews
for each row execute function private.guard_evidence_review_write();

create function private.guard_evidence_access_audit_write()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if tg_op<>'INSERT' or current_setting('avyl.evidence_access_handle',true) is distinct from new.evidence_id::text||':'||new.reader_user_id::text
    or auth.uid() is distinct from new.reader_user_id then
    raise exception 'evidence access audit is retrieval RPC controlled' using errcode='42501';
  end if;
  return new;
end;
$function$;
create trigger evidence_access_handle_audit_guard before insert or update or delete on private.evidence_access_handle_audit
for each row execute function private.guard_evidence_access_audit_write();

create function private.evidence_binding_valid(target_evidence_id uuid)
returns boolean language sql stable security definer set search_path = '' as $function$
  select exists(
    select 1 from private.evidence_records e
    join private.evidence_kind_registry k using (kind_code,kind_version)
    join public.operations o on o.shop_id=e.shop_id and o.operation_id=e.operation_id
    where e.evidence_id=target_evidence_id and o.operation_type=any(k.allowed_operation_types)
      and case e.kind_code
        when 'correction_support' then o.state='accepted' and o.operation_type='sale.correct'
          and exists(select 1 from public.sale_amendments a where a.shop_id=e.shop_id and a.id=e.sale_amendment_subject_id
            and a.operation_id=e.operation_id and a.event_session_id=e.event_session_id and a.actor_user_id=e.source_actor_user_id
            and a.actor_role=e.source_actor_role and a.amendment_kind='correction')
        when 'deposit_slip' then o.state='accepted' and o.operation_type='bank_deposit.record'
          and exists(select 1 from public.bank_deposits d where d.shop_id=e.shop_id and d.id=e.bank_deposit_subject_id
            and d.operation_id=e.operation_id and d.shop_session_id=e.shop_session_id and d.actor_user_id=e.source_actor_user_id)
        when 'supplier_invoice' then o.state='accepted' and o.operation_type='purchase.record'
          and exists(select 1 from public.purchases p where p.shop_id=e.shop_id and p.id=e.purchase_subject_id
            and p.operation_id=e.operation_id and p.shop_session_id=e.shop_session_id and p.actor_user_id=e.source_actor_user_id
            and p.origin='owner_procurement' and p.supplier_id is not null)
        when 'supplier_receipt' then o.state='accepted' and o.operation_type='purchase.receive'
          and exists(select 1 from public.receipts r join public.purchases p on p.shop_id=r.shop_id and p.id=r.purchase_id
            where r.shop_id=e.shop_id and r.id=e.receipt_subject_id and r.operation_id=e.operation_id
              and r.shop_session_id=e.shop_session_id and r.actor_user_id=e.source_actor_user_id
              and p.origin='owner_procurement' and p.supplier_id is not null)
        else false
      end
  )
$function$;

create function private.evidence_object_identity_valid(target_evidence_id uuid)
returns boolean language sql stable security definer set search_path = '' as $function$
  select exists(
    select 1 from private.evidence_records e join storage.objects o
      on o.id=e.storage_object_id and o.bucket_id=e.bucket_id and o.name=e.object_path
    where e.evidence_id=target_evidence_id and e.state in ('COMMITTED','REVOKED')
      and o.owner is not null and o.owner=e.storage_owner
      and o.owner_id is not null and o.owner_id=e.storage_owner_id
      and o.version is not null and o.version=e.storage_version
      and o.metadata is not null and o.metadata ? 'eTag' and nullif(o.metadata->>'eTag','')=e.storage_etag
      and o.metadata ? 'size' and nullif(o.metadata->>'size','')::bigint=e.verified_size
      and o.metadata ? 'mimetype' and nullif(o.metadata->>'mimetype','')=e.declared_content_type
      and e.storage_owner=e.uploader_user_id and e.storage_owner_id=e.uploader_user_id::text
  )
$function$;

create function private.evidence_read_allowed(target_bucket text,target_path text)
returns boolean language sql stable security definer set search_path = '' as $function$
  select coalesce((select auth.uid() is not null and exists(
    select 1 from private.evidence_records e join public.shop_memberships m
      on m.shop_id=e.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null
    where e.bucket_id=target_bucket and e.object_path=target_path and e.state='COMMITTED'
      and private.evidence_object_identity_valid(e.evidence_id)
      and (m.role='owner'::public.shop_role
        or (m.role='worker'::public.shop_role and e.uploader_user_id=(select auth.uid())))
  )),false)
$function$;

create function private.evidence_upload_allowed(target_bucket text,target_path text)
returns boolean language sql volatile security definer set search_path = '' as $function$
  select coalesce((select auth.uid() is not null and exists(
    select 1 from private.evidence_records e join public.shop_memberships m
      on m.shop_id=e.shop_id and m.id=e.uploader_membership_id and m.user_id=(select auth.uid())
        and m.role=e.uploader_role_snapshot and m.revoked_at is null
    where e.bucket_id=target_bucket and e.object_path=target_path and e.state='PENDING_UPLOAD'
      and e.expires_at>clock_timestamp() and e.uploader_user_id=(select auth.uid())
      and private.evidence_binding_valid(e.evidence_id)
  )),false)
$function$;

create function private.resolve_evidence_subject(target_kind text,target_subject_id uuid)
returns table(shop_id uuid,operation_id uuid,event_session_id uuid,shop_session_id uuid,
  source_actor_user_id uuid,source_actor_role public.shop_role,canonical_subject_type text,supplier_backed boolean)
language plpgsql stable security definer set search_path = '' as $function$
declare matches integer; actor uuid:=auth.uid();
begin
  if actor is null then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  case target_kind
    when 'correction_support' then
      select count(*) into matches from public.sale_amendments a
        where a.id=target_subject_id and exists(select 1 from public.shop_memberships m
          where m.shop_id=a.shop_id and m.user_id=actor and m.revoked_at is null);
      if matches<>1 then raise exception 'evidence_subject_missing_or_ambiguous' using errcode='22023'; end if;
      return query select a.shop_id,a.operation_id,a.event_session_id,null::uuid,a.actor_user_id,a.actor_role,
        'sale_amendment'::text,false from public.sale_amendments a where a.id=target_subject_id
          and exists(select 1 from public.shop_memberships m
            where m.shop_id=a.shop_id and m.user_id=actor and m.revoked_at is null);
    when 'deposit_slip' then
      select count(*) into matches from public.bank_deposits d
        where d.id=target_subject_id and exists(select 1 from public.shop_memberships m
          where m.shop_id=d.shop_id and m.user_id=actor and m.revoked_at is null);
      if matches<>1 then raise exception 'evidence_subject_missing_or_ambiguous' using errcode='22023'; end if;
      return query select d.shop_id,d.operation_id,null::uuid,d.shop_session_id,d.actor_user_id,
        null::public.shop_role,'bank_deposit'::text,false from public.bank_deposits d where d.id=target_subject_id
          and exists(select 1 from public.shop_memberships m
            where m.shop_id=d.shop_id and m.user_id=actor and m.revoked_at is null);
    when 'supplier_invoice' then
      select count(*) into matches from public.purchases p
        where p.id=target_subject_id and exists(select 1 from public.shop_memberships m
          where m.shop_id=p.shop_id and m.user_id=actor and m.revoked_at is null);
      if matches<>1 then raise exception 'evidence_subject_missing_or_ambiguous' using errcode='22023'; end if;
      return query select p.shop_id,p.operation_id,null::uuid,p.shop_session_id,p.actor_user_id,
        null::public.shop_role,'purchase'::text,p.origin='owner_procurement' and p.supplier_id is not null
        from public.purchases p where p.id=target_subject_id and exists(select 1 from public.shop_memberships m
          where m.shop_id=p.shop_id and m.user_id=actor and m.revoked_at is null);
    when 'supplier_receipt' then
      select count(*) into matches from public.receipts r
        where r.id=target_subject_id and exists(select 1 from public.shop_memberships m
          where m.shop_id=r.shop_id and m.user_id=actor and m.revoked_at is null);
      if matches<>1 then raise exception 'evidence_subject_missing_or_ambiguous' using errcode='22023'; end if;
      return query select r.shop_id,r.operation_id,null::uuid,r.shop_session_id,r.actor_user_id,
        null::public.shop_role,'receipt'::text,p.origin='owner_procurement' and p.supplier_id is not null
        from public.receipts r join public.purchases p on p.shop_id=r.shop_id and p.id=r.purchase_id
        where r.id=target_subject_id and exists(select 1 from public.shop_memberships m
          where m.shop_id=r.shop_id and m.user_id=actor and m.revoked_at is null);
    when 'operation_resolution_support' then
      select count(*) into matches from public.operations o
        where o.operation_id=target_subject_id and exists(select 1 from public.shop_memberships m
          where m.shop_id=o.shop_id and m.user_id=actor and m.revoked_at is null);
      if matches<>1 then raise exception 'evidence_subject_missing_or_ambiguous' using errcode='22023'; end if;
      return query select o.shop_id,o.operation_id,null::uuid,o.shop_session_id,o.actor_user_id,
        o.actor_role,'operation'::text,false from public.operations o where o.operation_id=target_subject_id
          and exists(select 1 from public.shop_memberships m
            where m.shop_id=o.shop_id and m.user_id=actor and m.revoked_at is null);
    else
      raise exception 'evidence_kind_unsupported' using errcode='22023';
  end case;
end;
$function$;

create function public.create_evidence_upload_intent(p_request_id uuid,p_kind_code text,p_subject_id uuid)
returns table(evidence_id uuid,object_path text,expires_at timestamptz,state text)
language plpgsql security definer set search_path = '' as $function$
declare
  actor uuid; kind_row private.evidence_kind_registry; binding record; locked_binding record;
  membership_row public.shop_memberships; operation_row public.operations; existing private.evidence_records;
  new_evidence_id uuid; new_object_uuid uuid; path_value text; created_value timestamptz;
begin
  actor:=auth.uid();
  if coalesce(auth.role(),'')<>'authenticated' or actor is null or p_request_id is null or p_subject_id is null then
    raise exception 'not_authorized_or_invalid_request' using errcode='42501';
  end if;
  select k.* into kind_row from private.evidence_kind_registry k
    where k.kind_code=p_kind_code and k.kind_version=1 and k.enabled_for_intent;
  if not found then raise exception 'evidence_kind_not_enabled' using errcode='22023'; end if;
  select * into binding from private.resolve_evidence_subject(kind_row.kind_code,p_subject_id);
  if not found or binding.canonical_subject_type<>kind_row.canonical_subject_type
    or (kind_row.requires_supplier_identity and not binding.supplier_backed) then
    raise exception 'evidence_subject_incompatible' using errcode='23514';
  end if;

  select m.* into membership_row from public.shop_memberships m
    where m.shop_id=binding.shop_id and m.user_id=actor and m.revoked_at is null for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    binding.shop_id::text||':'||actor::text||':'||p_request_id::text,13));

  select o.* into operation_row from public.operations o
    where o.shop_id=binding.shop_id and o.operation_id=binding.operation_id for share;
  if not found or operation_row.state<>'accepted' or not (operation_row.operation_type=any(kind_row.allowed_operation_types)) then
    raise exception 'evidence_operation_incompatible' using errcode='23514';
  end if;

  case kind_row.kind_code
    when 'correction_support' then
      perform 1 from public.sale_amendments a where a.shop_id=binding.shop_id and a.id=p_subject_id for share;
    when 'deposit_slip' then
      perform 1 from public.bank_deposits d where d.shop_id=binding.shop_id and d.id=p_subject_id for share;
    when 'supplier_invoice' then
      perform 1 from public.purchases p where p.shop_id=binding.shop_id and p.id=p_subject_id for share;
    when 'supplier_receipt' then
      perform 1 from public.receipts r where r.shop_id=binding.shop_id and r.id=p_subject_id for share;
  end case;
  select * into locked_binding from private.resolve_evidence_subject(kind_row.kind_code,p_subject_id);
  if row(locked_binding.shop_id,locked_binding.operation_id,locked_binding.event_session_id,
      locked_binding.shop_session_id,locked_binding.source_actor_user_id,locked_binding.source_actor_role,
      locked_binding.canonical_subject_type,locked_binding.supplier_backed)
     is distinct from
     row(binding.shop_id,binding.operation_id,binding.event_session_id,binding.shop_session_id,
      binding.source_actor_user_id,binding.source_actor_role,binding.canonical_subject_type,binding.supplier_backed) then
    raise exception 'evidence_subject_binding_changed' using errcode='23514';
  end if;
  if membership_row.role='worker' and
    (operation_row.actor_user_id<>actor or operation_row.actor_role<>'worker'::public.shop_role) then
    raise exception 'not_authorized' using errcode='42501';
  end if;

  select e.* into existing from private.evidence_records e
    where e.shop_id=binding.shop_id and e.uploader_user_id=actor and e.request_id=p_request_id for update;
  if found then
    if existing.kind_code<>kind_row.kind_code or existing.kind_version<>kind_row.kind_version
      or existing.operation_id<>binding.operation_id or existing.event_session_id is distinct from binding.event_session_id
      or existing.shop_session_id is distinct from binding.shop_session_id
      or existing.source_actor_user_id<>binding.source_actor_user_id
      or existing.source_actor_role is distinct from binding.source_actor_role
      or existing.operation_subject_id is distinct from (case when binding.canonical_subject_type='operation' then p_subject_id end)
      or existing.sale_amendment_subject_id is distinct from (case when binding.canonical_subject_type='sale_amendment' then p_subject_id end)
      or existing.bank_deposit_subject_id is distinct from (case when binding.canonical_subject_type='bank_deposit' then p_subject_id end)
      or existing.purchase_subject_id is distinct from (case when binding.canonical_subject_type='purchase' then p_subject_id end)
      or existing.receipt_subject_id is distinct from (case when binding.canonical_subject_type='receipt' then p_subject_id end) then
      raise exception 'request_id_binding_conflict' using errcode='23505';
    end if;
    if existing.state='PENDING_UPLOAD' and existing.expires_at<=clock_timestamp() then
      perform set_config('avyl.evidence_write','expire',true);
      perform set_config('avyl.evidence_actor_user_id','',true);
      perform set_config('avyl.evidence_reason_code','upload_intent_expired',true);
      update private.evidence_records set state='EXPIRED',transition_seq=transition_seq+1
        where evidence_records.evidence_id=existing.evidence_id;
      existing.state:='EXPIRED';
    end if;
    return query select existing.evidence_id,existing.object_path,existing.expires_at,existing.state;
    return;
  end if;

  new_evidence_id:=gen_random_uuid();
  new_object_uuid:=gen_random_uuid();
  path_value:='v1/'||binding.shop_id::text||'/'||new_evidence_id::text||'/'||new_object_uuid::text;
  created_value:=clock_timestamp();
  perform set_config('avyl.evidence_write','intent',true);
  insert into private.evidence_records
    (evidence_id,shop_id,uploader_user_id,uploader_role_snapshot,uploader_membership_id,request_id,
     kind_code,kind_version,operation_id,event_session_id,shop_session_id,source_actor_user_id,
     source_actor_role,operation_subject_id,sale_amendment_subject_id,bank_deposit_subject_id,
     purchase_subject_id,receipt_subject_id,object_uuid,object_path,created_at,expires_at)
  values (new_evidence_id,binding.shop_id,actor,membership_row.role,membership_row.id,p_request_id,
    kind_row.kind_code,kind_row.kind_version,binding.operation_id,binding.event_session_id,binding.shop_session_id,
    binding.source_actor_user_id,binding.source_actor_role,
    case when binding.canonical_subject_type='operation' then p_subject_id end,
    case when binding.canonical_subject_type='sale_amendment' then p_subject_id end,
    case when binding.canonical_subject_type='bank_deposit' then p_subject_id end,
    case when binding.canonical_subject_type='purchase' then p_subject_id end,
    case when binding.canonical_subject_type='receipt' then p_subject_id end,
    new_object_uuid,path_value,created_value,created_value+interval '30 minutes');
  return query select new_evidence_id,path_value,created_value+interval '30 minutes','PENDING_UPLOAD'::text;
end;
$function$;

revoke all on function private.resolve_evidence_subject(text,uuid),
  public.create_evidence_upload_intent(uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.create_evidence_upload_intent(uuid,text,uuid) to authenticated;

create function private.lock_evidence_source(target_evidence_id uuid)
returns void language plpgsql security definer set search_path = '' as $function$
declare e private.evidence_records; m public.shop_memberships; o public.operations;
begin
  select r.* into e from private.evidence_records r where r.evidence_id=target_evidence_id;
  if not found then raise exception 'evidence_not_found' using errcode='P0002'; end if;
  select sm.* into m from public.shop_memberships sm
    where sm.id=e.uploader_membership_id and sm.shop_id=e.shop_id and sm.user_id=e.uploader_user_id
      and sm.role=e.uploader_role_snapshot and sm.revoked_at is null for share;
  if not found then raise exception 'evidence_uploader_not_currently_authorized' using errcode='42501'; end if;
  select op.* into o from public.operations op
    where op.shop_id=e.shop_id and op.operation_id=e.operation_id for share;
  if not found then raise exception 'evidence_operation_missing' using errcode='23514'; end if;
  case e.canonical_subject_type
    when 'sale_amendment' then
      perform 1 from public.sale_amendments a where a.shop_id=e.shop_id and a.id=e.sale_amendment_subject_id for share;
    when 'bank_deposit' then
      perform 1 from public.bank_deposits d where d.shop_id=e.shop_id and d.id=e.bank_deposit_subject_id for share;
    when 'purchase' then
      perform 1 from public.purchases p where p.shop_id=e.shop_id and p.id=e.purchase_subject_id for share;
    when 'receipt' then
      perform 1 from public.receipts r where r.shop_id=e.shop_id and r.id=e.receipt_subject_id for share;
    when 'operation' then null;
    else raise exception 'evidence_subject_type_invalid' using errcode='23514';
  end case;
  if not private.evidence_binding_valid(target_evidence_id) then
    raise exception 'evidence_canonical_binding_invalid' using errcode='23514';
  end if;
end;
$function$;

create function public.evidence_finalize_context(p_evidence_id uuid,p_verified_user_id uuid)
returns table(status text,bucket_id text,object_path text,object_present boolean,object_id uuid,
  object_owner uuid,object_owner_id text,object_version text,object_etag text,object_size bigint,declared_content_type text)
language plpgsql security definer set search_path = '' as $function$
declare e private.evidence_records; o storage.objects; m public.shop_memberships;
begin
  if coalesce(auth.role(),'')<>'service_role' or p_evidence_id is null or p_verified_user_id is null then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  perform private.lock_evidence_source(p_evidence_id);
  select r.* into e from private.evidence_records r where r.evidence_id=p_evidence_id for update;
  if not found or e.uploader_user_id<>p_verified_user_id then raise exception 'not_authorized' using errcode='42501'; end if;
  if e.state='PENDING_UPLOAD' and e.expires_at<=clock_timestamp() then
    perform set_config('avyl.evidence_write','expire',true);
    perform set_config('avyl.evidence_actor_user_id','',true);
    perform set_config('avyl.evidence_reason_code','upload_intent_expired',true);
    update private.evidence_records set state='EXPIRED',transition_seq=transition_seq+1 where evidence_records.evidence_id=e.evidence_id;
    e.state:='EXPIRED';
  end if;
  select so.* into o from storage.objects so where so.bucket_id=e.bucket_id and so.name=e.object_path;
  if not found then
    return query select e.state,e.bucket_id,e.object_path,false,null::uuid,null::uuid,null::text,null::text,null::text,null::bigint,null::text;
    return;
  end if;
  return query select e.state,e.bucket_id,e.object_path,true,o.id,o.owner,o.owner_id,o.version,
    nullif(o.metadata->>'eTag',''),nullif(o.metadata->>'size','')::bigint,nullif(o.metadata->>'mimetype','');
end;
$function$;

create function public.finalize_evidence(p_evidence_id uuid,p_verified_user_id uuid,
  p_storage_object_id uuid,p_storage_owner uuid,p_storage_owner_id text,p_storage_version text,p_storage_etag text,
  p_size bigint,p_declared_content_type text,p_detected_content_type text,p_sha256 bytea,p_finalizer_version text)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare e private.evidence_records; observed storage.objects; failure_code text; committed_value timestamptz;
begin
  if coalesce(auth.role(),'')<>'service_role' or p_evidence_id is null or p_verified_user_id is null then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  if p_size is null or p_sha256 is null or octet_length(p_sha256)<>32
    or p_finalizer_version is null or p_finalizer_version !~ '^[a-zA-Z0-9._-]{1,64}$' then
    raise exception 'invalid_finalizer_observation' using errcode='22023';
  end if;
  perform private.lock_evidence_source(p_evidence_id);
  select r.* into e from private.evidence_records r where r.evidence_id=p_evidence_id for update;
  if not found or e.uploader_user_id<>p_verified_user_id then raise exception 'not_authorized' using errcode='42501'; end if;
  if e.state='PENDING_UPLOAD' and e.expires_at<=clock_timestamp() then
    perform set_config('avyl.evidence_write','expire',true);
    perform set_config('avyl.evidence_actor_user_id','',true);
    perform set_config('avyl.evidence_reason_code','upload_intent_expired',true);
    update private.evidence_records set state='EXPIRED',transition_seq=transition_seq+1 where evidence_records.evidence_id=e.evidence_id;
    return jsonb_build_object('status','EXPIRED','evidence_id',e.evidence_id);
  end if;
  if e.state in ('EXPIRED','INVALID','REVOKED') then
    return jsonb_build_object('status',e.state,'evidence_id',e.evidence_id);
  end if;
  select so.* into observed from storage.objects so where so.bucket_id=e.bucket_id and so.name=e.object_path for share;
  if not found then return jsonb_build_object('status','MISSING_OBJECT','evidence_id',e.evidence_id); end if;
  if observed.id is null or observed.owner is null or observed.owner_id is null or observed.version is null
    or observed.metadata is null or nullif(observed.metadata->>'eTag','') is null
    or nullif(observed.metadata->>'size','') is null or nullif(observed.metadata->>'mimetype','') is null then
    return jsonb_build_object('status','INTEGRITY_FAILURE','evidence_id',e.evidence_id);
  end if;
  if observed.id is distinct from p_storage_object_id or observed.owner is distinct from p_storage_owner
    or observed.owner_id is distinct from p_storage_owner_id or observed.version is distinct from p_storage_version
    or nullif(observed.metadata->>'eTag','') is distinct from p_storage_etag
    or nullif(observed.metadata->>'size','')::bigint is distinct from p_size
    or nullif(observed.metadata->>'mimetype','') is distinct from p_declared_content_type
    or observed.owner is distinct from e.uploader_user_id or observed.owner_id is distinct from e.uploader_user_id::text then
    return jsonb_build_object('status','INTEGRITY_FAILURE','evidence_id',e.evidence_id);
  end if;
  if e.state='COMMITTED' then
    if e.storage_object_id is distinct from p_storage_object_id or e.storage_owner is distinct from p_storage_owner
      or e.storage_owner_id is distinct from p_storage_owner_id or e.storage_version is distinct from p_storage_version
      or e.storage_etag is distinct from p_storage_etag or e.verified_size is distinct from p_size
      or e.declared_content_type is distinct from p_declared_content_type
      or e.detected_content_type is distinct from p_detected_content_type or e.verified_sha256 is distinct from p_sha256
      or not private.evidence_object_identity_valid(e.evidence_id) then
      raise exception 'evidence_finalization_conflict' using errcode='23505';
    end if;
    return jsonb_build_object('status','COMMITTED','evidence_id',e.evidence_id,'committed_at',e.committed_at);
  end if;

  failure_code:=case
    when p_size<1 or p_size>8388608 then 'invalid_size'
    when p_detected_content_type not in ('image/jpeg','image/png','application/pdf') then 'invalid_format'
    when p_declared_content_type not in ('image/jpeg','image/png','application/pdf')
      or p_detected_content_type is distinct from p_declared_content_type then 'mime_mismatch'
    else null end;
  if failure_code is not null then
    perform set_config('avyl.evidence_write','invalidate',true);
    perform set_config('avyl.evidence_actor_user_id','',true);
    perform set_config('avyl.evidence_reason_code',failure_code,true);
    perform set_config('avyl.evidence_finalizer_version',p_finalizer_version,true);
    update private.evidence_records set state='INVALID',transition_seq=transition_seq+1
      where evidence_records.evidence_id=e.evidence_id;
    return jsonb_build_object('status','INVALID','evidence_id',e.evidence_id,'reason_code',failure_code);
  end if;

  perform set_config('avyl.evidence_write','finalize',true);
  perform set_config('avyl.evidence_actor_user_id','',true);
  perform set_config('avyl.evidence_reason_code','finalizer_verified',true);
  perform set_config('avyl.evidence_finalizer_version',p_finalizer_version,true);
  committed_value:=clock_timestamp();
  update private.evidence_records set state='COMMITTED',transition_seq=transition_seq+1,
    committed_at=committed_value,finalizer_version=p_finalizer_version,storage_object_id=observed.id,
    storage_owner=observed.owner,storage_owner_id=observed.owner_id,storage_version=observed.version,
    storage_etag=observed.metadata->>'eTag',verified_size=p_size,
    declared_content_type=p_declared_content_type,detected_content_type=p_detected_content_type,verified_sha256=p_sha256
    where evidence_records.evidence_id=e.evidence_id;
  return jsonb_build_object('status','COMMITTED','evidence_id',e.evidence_id,
    'committed_at',committed_value);
end;
$function$;

revoke all on function private.lock_evidence_source(uuid),
  public.evidence_finalize_context(uuid,uuid),
  public.finalize_evidence(uuid,uuid,uuid,uuid,text,text,text,bigint,text,text,bytea,text)
  from public,anon,authenticated,service_role;
grant execute on function public.evidence_finalize_context(uuid,uuid),
  public.finalize_evidence(uuid,uuid,uuid,uuid,text,text,text,bigint,text,text,bytea,text) to service_role;

create function public.evidence_retrieval_handle(p_evidence_id uuid)
returns table(bucket_id text,object_path text)
language plpgsql security definer set search_path = '' as $function$
declare actor uuid; e private.evidence_records; m public.shop_memberships;
begin
  actor:=auth.uid();
  if coalesce(auth.role(),'')<>'authenticated' or actor is null or p_evidence_id is null then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  select r.* into e from private.evidence_records r where r.evidence_id=p_evidence_id;
  if not found then raise exception 'evidence_not_found' using errcode='P0002'; end if;
  select sm.* into m from public.shop_memberships sm
    where sm.shop_id=e.shop_id and sm.user_id=actor and sm.revoked_at is null for share;
  if not found or (m.role='worker' and e.uploader_user_id<>actor) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  select r.* into e from private.evidence_records r where r.evidence_id=p_evidence_id for share;
  if not found or e.state<>'COMMITTED' or not private.evidence_object_identity_valid(e.evidence_id) then
    raise exception 'evidence_unavailable' using errcode='P0002';
  end if;
  perform set_config('avyl.evidence_access_handle',e.evidence_id::text||':'||actor::text,true);
  insert into private.evidence_access_handle_audit(evidence_id,reader_user_id,reader_membership_id)
    values(e.evidence_id,actor,m.id);
  return query select e.bucket_id,e.object_path;
end;
$function$;

create function public.review_evidence(p_evidence_id uuid,p_decision text,p_reason_code text)
returns table(evidence_id uuid,review_seq integer,decision text,recorded_at timestamptz)
language plpgsql security definer set search_path = '' as $function$
declare actor uuid; shop uuid; m public.shop_memberships; e private.evidence_records; next_seq integer; at_time timestamptz;
begin
  actor:=auth.uid();
  if coalesce(auth.role(),'')<>'authenticated' or actor is null or p_evidence_id is null
    or p_decision not in ('ACCEPTED','REJECTED') or p_reason_code !~ '^[a-z][a-z0-9_]{1,63}$' then
    raise exception 'not_authorized_or_invalid_review' using errcode='42501';
  end if;
  select r.shop_id into shop from private.evidence_records r where r.evidence_id=p_evidence_id;
  if not found then raise exception 'evidence_not_found' using errcode='P0002'; end if;
  select sm.* into m from public.shop_memberships sm
    where sm.shop_id=shop and sm.user_id=actor and sm.role='owner'::public.shop_role and sm.revoked_at is null for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select r.* into e from private.evidence_records r where r.evidence_id=p_evidence_id for update;
  if not found or e.shop_id is distinct from shop or e.state<>'COMMITTED' then
    raise exception 'evidence_not_reviewable' using errcode='23514';
  end if;
  select coalesce(max(r.review_seq),0)+1 into next_seq from private.evidence_reviews r where r.evidence_id=e.evidence_id;
  at_time:=clock_timestamp();
  perform set_config('avyl.evidence_review',e.evidence_id::text||':'||actor::text,true);
  insert into private.evidence_reviews(evidence_id,review_seq,reviewer_user_id,decision,reason_code,recorded_at)
    values(e.evidence_id,next_seq,actor,p_decision,p_reason_code,at_time);
  return query select e.evidence_id,next_seq,p_decision,at_time;
end;
$function$;

create function public.revoke_evidence(p_evidence_id uuid,p_reason_code text)
returns table(evidence_id uuid,state text,transition_seq integer)
language plpgsql security definer set search_path = '' as $function$
declare actor uuid; shop uuid; m public.shop_memberships; e private.evidence_records;
begin
  actor:=auth.uid();
  if coalesce(auth.role(),'')<>'authenticated' or actor is null or p_evidence_id is null
    or p_reason_code !~ '^[a-z][a-z0-9_]{1,63}$' then
    raise exception 'not_authorized_or_invalid_revocation' using errcode='42501';
  end if;
  select r.shop_id into shop from private.evidence_records r where r.evidence_id=p_evidence_id;
  if not found then raise exception 'evidence_not_found' using errcode='P0002'; end if;
  select sm.* into m from public.shop_memberships sm
    where sm.shop_id=shop and sm.user_id=actor and sm.role='owner'::public.shop_role and sm.revoked_at is null for share;
  if not found then raise exception 'not_authorized' using errcode='42501'; end if;
  select r.* into e from private.evidence_records r where r.evidence_id=p_evidence_id for update;
  if not found or e.shop_id is distinct from shop or e.state<>'COMMITTED' then
    raise exception 'evidence_not_revokeable' using errcode='23514';
  end if;
  perform set_config('avyl.evidence_write','revoke',true);
  perform set_config('avyl.evidence_actor_user_id',actor::text,true);
  perform set_config('avyl.evidence_reason_code',p_reason_code,true);
  update private.evidence_records er set state='REVOKED',transition_seq=er.transition_seq+1
    where er.evidence_id=e.evidence_id;
  return query select e.evidence_id,'REVOKED'::text,e.transition_seq+1;
end;
$function$;

create function private.eligible_evidence_for_operation(target_shop_id uuid,target_operation_id uuid,
  target_kind_code text,target_kind_version integer)
returns table(evidence_id uuid)
language sql stable security definer set search_path = '' as $function$
  select e.evidence_id from private.evidence_records e
  join private.evidence_kind_registry k using (kind_code,kind_version)
  where e.shop_id=target_shop_id and e.operation_id=target_operation_id
    and e.kind_code=target_kind_code and e.kind_version=target_kind_version
    and e.state='COMMITTED' and private.evidence_binding_valid(e.evidence_id)
    and private.evidence_object_identity_valid(e.evidence_id)
    and not (k.review_policy='acceptance_not_required_rejection_excludes' and exists(
      select 1 from private.evidence_reviews r where r.evidence_id=e.evidence_id
        and r.review_seq=(select max(last_review.review_seq) from private.evidence_reviews last_review where last_review.evidence_id=e.evidence_id)
        and r.decision='REJECTED'))
  order by e.evidence_id
$function$;

revoke all on function public.evidence_retrieval_handle(uuid),
  public.review_evidence(uuid,text,text),public.revoke_evidence(uuid,text),
  private.eligible_evidence_for_operation(uuid,uuid,text,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.evidence_retrieval_handle(uuid),
  public.review_evidence(uuid,text,text),public.revoke_evidence(uuid,text) to authenticated;

create function public.evidence_cleanup_candidates(p_limit integer default 100)
returns table(bucket_id text,object_path text,reason_code text)
language plpgsql security definer set search_path = '' as $function$
declare due record;
begin
  if coalesce(auth.role(),'')<>'service_role' or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'not_authorized_or_invalid_limit' using errcode='42501';
  end if;
  for due in
    select e.evidence_id from private.evidence_records e
    where e.state='PENDING_UPLOAD' and e.expires_at<=clock_timestamp()
      and e.created_at<=clock_timestamp()-interval '30 days'
    order by e.evidence_id for update skip locked
  loop
    perform set_config('avyl.evidence_write','expire',true);
    perform set_config('avyl.evidence_actor_user_id','',true);
    perform set_config('avyl.evidence_reason_code','upload_intent_expired',true);
    update private.evidence_records set state='EXPIRED',transition_seq=transition_seq+1
      where evidence_records.evidence_id=due.evidence_id and state='PENDING_UPLOAD';
  end loop;
  return query
    with bound_objects as (
      select e.bucket_id,e.object_path,
        case e.state when 'EXPIRED' then 'expired_intent' else 'invalid_evidence' end reason_code,
        e.created_at candidate_at
      from private.evidence_records e
      join storage.objects o on o.bucket_id=e.bucket_id and o.name=e.object_path
      where e.state in ('EXPIRED','INVALID') and e.created_at<=clock_timestamp()-interval '30 days'
    ), orphan_objects as (
      select o.bucket_id,o.name,'metadata_less_orphan'::text,o.created_at
      from storage.objects o
      where o.bucket_id='shop-evidence'
        and o.name ~ '^v1/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        and o.created_at<=clock_timestamp()-interval '30 days'
        and not exists(select 1 from private.evidence_records e where e.bucket_id=o.bucket_id and e.object_path=o.name)
    )
    select c.bucket_id,c.object_path,c.reason_code from (
      select * from bound_objects union all select * from orphan_objects
    ) c order by c.candidate_at,c.object_path limit p_limit;
end;
$function$;

create policy shop_evidence_authenticated_insert on storage.objects
  for insert to authenticated
  with check (bucket_id='shop-evidence' and private.evidence_upload_allowed(bucket_id,name)
    and storage.allow_only_operation('storage.object.upload'));
create policy shop_evidence_scoped_authenticated_select on storage.objects
  for select to authenticated
  using (bucket_id='shop-evidence' and private.evidence_read_allowed(bucket_id,name)
    and storage.allow_any_operation(ARRAY['storage.object.get_authenticated','storage.object.list']));

revoke all on function public.evidence_cleanup_candidates(integer) from public,anon,authenticated,service_role;
grant execute on function public.evidence_cleanup_candidates(integer) to service_role;

create function private.assert_evidence_capabilities()
returns void language plpgsql security definer set search_path = '' as $function$
declare
  spec record; constraint_row record; child_columns text[]; parent_columns text[];
  actual_fingerprint text; actual_prosecdef boolean; actual_owner text; actual_config text[]; policy_row record;
begin
  if not exists(select 1 from storage.buckets b where b.id='shop-evidence' and b.name='shop-evidence'
      and b.public is false and b.file_size_limit=8388608
      and b.allowed_mime_types=array['image/jpeg','image/png','application/pdf']::text[]) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_bucket_capability_invalid';
  end if;
  if (select count(*) from private.evidence_kind_registry)<>5
    or exists(select 1 from (values
      ('correction_support','sale_amendment',array['sale.correct']::text[],true,false),
      ('deposit_slip','bank_deposit',array['bank_deposit.record']::text[],true,false),
      ('supplier_invoice','purchase',array['purchase.record']::text[],true,true),
      ('supplier_receipt','receipt',array['purchase.receive']::text[],true,true),
      ('operation_resolution_support','operation',array[]::text[],false,false)
    ) expected(kind_code,subject_type,allowed_types,enabled,requires_supplier)
      where not exists(select 1 from private.evidence_kind_registry k where k.kind_code=expected.kind_code and k.kind_version=1
        and k.canonical_subject_type=expected.subject_type and k.allowed_operation_types=expected.allowed_types
        and k.review_policy='acceptance_not_required_rejection_excludes' and k.evidence_set_semantics='all_eligible_items'
        and k.content_policy_ref='jpeg_png_pdf_basic_v1' and k.enabled_for_intent=expected.enabled
        and k.requires_supplier_identity=expected.requires_supplier)) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_kind_registry_semantics_invalid';
  end if;
  if (select encode(extensions.digest(pg_catalog.pg_get_constraintdef(c.oid),'sha256'),'hex')
      from pg_catalog.pg_constraint c where c.conrelid='private.evidence_records'::regclass and c.conname='evidence_subject_one_of_check')
      is distinct from '34734b4d24b9b0a42df3f1cb1c7644a85879062b9b78077fd9a636c719a1a014'
    or (select encode(extensions.digest(pg_catalog.pg_get_constraintdef(c.oid),'sha256'),'hex')
      from pg_catalog.pg_constraint c where c.conrelid='private.evidence_records'::regclass and c.conname='evidence_subject_provenance_completeness_check')
      is distinct from '64fc7e7a2de9fa962663428b740b963a9b2fa0c388b781fabf7effd727c02c4b'
    or (select encode(extensions.digest(pg_catalog.pg_get_constraintdef(c.oid),'sha256'),'hex')
      from pg_catalog.pg_constraint c where c.conrelid='private.evidence_records'::regclass and c.conname='evidence_records_state_check')
      is distinct from '1d7a368dadd068059d4362adb55e846bf4f987036eb64e570896d6b770202431'
    or (select encode(extensions.digest(pg_catalog.pg_get_constraintdef(c.oid),'sha256'),'hex')
      from pg_catalog.pg_constraint c where c.conrelid='private.evidence_records'::regclass and c.conname='evidence_expiry_shape_check')
      is distinct from '9d1f580bbbf4ae608e53c3a844d46674bbf60b700b1b1f6f254acd264e36c2e4'
    or (select encode(extensions.digest(pg_catalog.pg_get_constraintdef(c.oid),'sha256'),'hex')
      from pg_catalog.pg_constraint c where c.conrelid='private.evidence_records'::regclass and c.conname='evidence_committed_identity_check')
      is distinct from '566e635810445e6d378854ffc2c5687bc90ed4843bdc3e13133a14d7625feaed' then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_subject_or_lifecycle_check_invalid';
  end if;
  if (select encode(extensions.digest(pg_catalog.pg_get_constraintdef(c.oid),'sha256'),'hex')
      from pg_catalog.pg_constraint c where c.conrelid='private.evidence_records'::regclass
        and c.conname='evidence_server_object_path_check')
    is distinct from '5add2b92681af67bd9a1675e4679bf04663aeedb83532c778d2c2af43814374b' then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',
      detail='evidence_server_object_path_constraint_definition_mismatch';
  end if;
  if (select encode(extensions.digest(pg_catalog.pg_get_constraintdef(c.oid),'sha256'),'hex')
      from pg_catalog.pg_constraint c where c.conrelid='private.evidence_state_transitions'::regclass
        and c.conname='evidence_transition_actor_shape')
    is distinct from '33c6f663821cd485523e153eaa1a6cf0aec91f85293d9714a8598e9dffed67b1' then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',
      detail='evidence_transition_actor_shape_constraint_definition_mismatch';
  end if;
  if (select encode(extensions.digest(pg_catalog.pg_get_constraintdef(c.oid),'sha256'),'hex')
      from pg_catalog.pg_constraint c
      where c.conrelid='private.evidence_state_transitions'::regclass
        and c.conname='evidence_transition_edge_check')
    is distinct from '2242854110eb8d731688fcc56303611bab6cab73dc9c14e66d2cd88eeb16ec8f' then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',
      detail='evidence_lifecycle_edge_constraint_definition_mismatch';
  end if;

  for spec in select * from (values
    ('public.sale_amendments'::regclass,'sale_amendments_evidence_provenance_unique'::text,'u'::"char",null::regclass,
      array['shop_id','id','operation_id','event_session_id','actor_user_id','actor_role']::text[],null::text[]),
    ('public.bank_deposits'::regclass,'bank_deposits_evidence_provenance_unique'::text,'u'::"char",null::regclass,
      array['shop_id','id','operation_id','shop_session_id','actor_user_id']::text[],null::text[]),
    ('public.purchases'::regclass,'purchases_evidence_provenance_unique'::text,'u'::"char",null::regclass,
      array['shop_id','id','operation_id','shop_session_id','actor_user_id']::text[],null::text[]),
    ('public.receipts'::regclass,'receipts_evidence_provenance_unique'::text,'u'::"char",null::regclass,
      array['shop_id','id','operation_id','shop_session_id','actor_user_id']::text[],null::text[]),
    ('public.shop_memberships'::regclass,'shop_memberships_evidence_provenance_unique'::text,'u'::"char",null::regclass,
      array['shop_id','id','user_id','role']::text[],null::text[]),
    ('public.operations'::regclass,'operations_amendment_provenance_unique'::text,'u'::"char",null::regclass,
      array['shop_id','operation_id','shop_session_id','actor_user_id','actor_role']::text[],null::text[]),
    ('private.evidence_records'::regclass,'evidence_kind_subject_fkey'::text,'f'::"char",'private.evidence_kind_registry'::regclass,
      array['kind_code','kind_version','canonical_subject_type']::text[],array['kind_code','kind_version','canonical_subject_type']::text[]),
    ('private.evidence_records'::regclass,'evidence_uploader_membership_fkey'::text,'f'::"char",'public.shop_memberships'::regclass,
      array['shop_id','uploader_membership_id','uploader_user_id','uploader_role_snapshot']::text[],
      array['shop_id','id','user_id','role']::text[]),
    ('private.evidence_records'::regclass,'evidence_operation_fkey'::text,'f'::"char",'public.operations'::regclass,
      array['shop_id','operation_id']::text[],array['shop_id','operation_id']::text[]),
    ('private.evidence_records'::regclass,'evidence_sale_amendment_provenance_fkey'::text,'f'::"char",'public.sale_amendments'::regclass,
      array['shop_id','sale_amendment_subject_id','operation_id','event_session_id','source_actor_user_id','source_actor_role']::text[],
      array['shop_id','id','operation_id','event_session_id','actor_user_id','actor_role']::text[]),
    ('private.evidence_records'::regclass,'evidence_bank_deposit_provenance_fkey'::text,'f'::"char",'public.bank_deposits'::regclass,
      array['shop_id','bank_deposit_subject_id','operation_id','shop_session_id','source_actor_user_id']::text[],
      array['shop_id','id','operation_id','shop_session_id','actor_user_id']::text[]),
    ('private.evidence_records'::regclass,'evidence_purchase_provenance_fkey'::text,'f'::"char",'public.purchases'::regclass,
      array['shop_id','purchase_subject_id','operation_id','shop_session_id','source_actor_user_id']::text[],
      array['shop_id','id','operation_id','shop_session_id','actor_user_id']::text[]),
    ('private.evidence_records'::regclass,'evidence_receipt_provenance_fkey'::text,'f'::"char",'public.receipts'::regclass,
      array['shop_id','receipt_subject_id','operation_id','shop_session_id','source_actor_user_id']::text[],
      array['shop_id','id','operation_id','shop_session_id','actor_user_id']::text[]),
    ('private.evidence_records'::regclass,'evidence_operation_provenance_fkey'::text,'f'::"char",'public.operations'::regclass,
      array['shop_id','operation_subject_id','shop_session_id','source_actor_user_id','source_actor_role']::text[],
      array['shop_id','operation_id','shop_session_id','actor_user_id','actor_role']::text[])
  ) v(child_table,constraint_name,constraint_type,parent_table,child_expected,parent_expected) loop
    select c.convalidated,c.confrelid,c.confdeltype,c.confupdtype,c.confmatchtype,c.condeferrable,c.condeferred into constraint_row
      from pg_catalog.pg_constraint c where c.conrelid=spec.child_table and c.conname=spec.constraint_name and c.contype=spec.constraint_type;
    if not found or not constraint_row.convalidated then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_constraint_missing:'||spec.constraint_name;
    end if;
    select array_agg(a.attname::text order by k.ord) into child_columns from pg_catalog.pg_constraint c
      cross join lateral unnest(c.conkey) with ordinality k(attnum,ord)
      join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum
      where c.conrelid=spec.child_table and c.conname=spec.constraint_name;
    if child_columns is distinct from spec.child_expected then
      raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_constraint_columns_invalid:'||spec.constraint_name;
    end if;
    if spec.constraint_type='f' then
      select array_agg(a.attname::text order by k.ord) into parent_columns from pg_catalog.pg_constraint c
        cross join lateral unnest(c.confkey) with ordinality k(attnum,ord)
        join pg_catalog.pg_attribute a on a.attrelid=c.confrelid and a.attnum=k.attnum
        where c.conrelid=spec.child_table and c.conname=spec.constraint_name;
      if constraint_row.confrelid is distinct from spec.parent_table or constraint_row.confdeltype<>'r'
        or constraint_row.confupdtype<>'a' or constraint_row.confmatchtype<>'s'
        or constraint_row.condeferrable or constraint_row.condeferred
        or parent_columns is distinct from spec.parent_expected then
        raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_fk_target_invalid:'||spec.constraint_name;
      end if;
    end if;
  end loop;

  if not exists(select 1 from pg_catalog.pg_attribute a where a.attrelid='private.evidence_records'::regclass
      and a.attname='canonical_subject_type' and a.attgenerated='s') then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_kind_subject_tie_invalid';
  end if;
  if (select count(*) from pg_catalog.pg_constraint c where c.conrelid='private.evidence_records'::regclass
      and c.conname in ('evidence_request_idempotency_unique','evidence_object_path_unique') and c.contype='u' and c.convalidated)<>2 then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_uniqueness_invalid';
  end if;
    if not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.evidence_kind_registry'::regclass
      and t.tgname='evidence_kind_registry_immutable' and t.tgenabled in ('O','A') and t.tgtype=27
      and t.tgfoid='private.reject_evidence_immutable_mutation()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.evidence_kind_registry'::regclass
      and t.tgname='evidence_kind_registry_no_truncate' and t.tgenabled in ('O','A') and t.tgtype=34
      and t.tgfoid='private.reject_evidence_immutable_mutation()'::regprocedure) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_registry_immutability_invalid';
  end if;
    if not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.evidence_records'::regclass
      and t.tgname='evidence_records_guard' and t.tgenabled in ('O','A') and t.tgtype=31
      and t.tgfoid='private.guard_evidence_record_write()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.evidence_records'::regclass
      and t.tgname='evidence_records_transition_history' and t.tgenabled in ('O','A') and t.tgtype=17
      and t.tgfoid='private.append_evidence_state_transition()'::regprocedure) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_lifecycle_guard_invalid';
  end if;
  if not exists(select 1 from pg_catalog.pg_constraint c where c.conrelid='private.evidence_reviews'::regclass
      and c.contype='p' and c.conkey=array[(select a.attnum from pg_catalog.pg_attribute a where a.attrelid=c.conrelid and a.attname='evidence_id'),
        (select a.attnum from pg_catalog.pg_attribute a where a.attrelid=c.conrelid and a.attname='review_seq')]::smallint[])
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.evidence_reviews'::regclass
      and t.tgname='evidence_reviews_guard' and t.tgenabled in ('O','A') and t.tgtype=31
      and t.tgfoid='private.guard_evidence_review_write()'::regprocedure) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_review_sequence_invalid';
  end if;
  if not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.evidence_state_transitions'::regclass
      and t.tgname='evidence_state_transitions_append_only' and t.tgenabled in ('O','A') and t.tgtype=27
      and t.tgfoid='private.reject_evidence_immutable_mutation()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.evidence_state_transitions'::regclass
      and t.tgname='evidence_state_transitions_no_truncate' and t.tgenabled in ('O','A') and t.tgtype=34
      and t.tgfoid='private.reject_evidence_immutable_mutation()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.evidence_reviews'::regclass
      and t.tgname='evidence_reviews_append_only' and t.tgenabled in ('O','A') and t.tgtype=27
      and t.tgfoid='private.reject_evidence_immutable_mutation()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.evidence_reviews'::regclass
      and t.tgname='evidence_reviews_no_truncate' and t.tgenabled in ('O','A') and t.tgtype=34
      and t.tgfoid='private.reject_evidence_immutable_mutation()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.evidence_access_handle_audit'::regclass
      and t.tgname='evidence_access_handle_audit_append_only' and t.tgenabled in ('O','A') and t.tgtype=27
      and t.tgfoid='private.reject_evidence_immutable_mutation()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.evidence_access_handle_audit'::regclass
      and t.tgname='evidence_access_handle_audit_no_truncate' and t.tgenabled in ('O','A') and t.tgtype=34
      and t.tgfoid='private.reject_evidence_immutable_mutation()'::regprocedure)
    or not exists(select 1 from pg_catalog.pg_trigger t where t.tgrelid='private.evidence_access_handle_audit'::regclass
      and t.tgname='evidence_access_handle_audit_guard' and t.tgenabled in ('O','A') and t.tgtype=31
      and t.tgfoid='private.guard_evidence_access_audit_write()'::regprocedure) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_history_immutability_invalid';
  end if;

  if not exists(select 1 from pg_catalog.pg_class c
      where c.oid='storage.objects'::regclass and c.relrowsecurity) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_storage_rls_disabled';
  end if;

  select p.policyname,p.cmd,p.roles,p.qual,p.with_check,
    encode(extensions.digest(coalesce(p.qual,'')||'|'||coalesce(p.with_check,''),'sha256'),'hex') as digest
    into policy_row from pg_catalog.pg_policies p where p.schemaname='storage' and p.tablename='objects'
      and p.policyname='shop_evidence_authenticated_insert';
  if not found or policy_row.cmd<>'INSERT' or policy_row.roles<>array['authenticated']::name[]
    or policy_row.qual is not null
    or policy_row.digest<>'650756025fe3f74ede0ed84abe9accdd7dc4d9af3eb841351a2219467122239b' then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_storage_insert_policy_invalid';
  end if;
  select p.policyname,p.cmd,p.roles,p.qual,p.with_check,
    encode(extensions.digest(coalesce(p.qual,'')||'|'||coalesce(p.with_check,''),'sha256'),'hex') as digest
    into policy_row from pg_catalog.pg_policies p where p.schemaname='storage' and p.tablename='objects'
      and p.policyname='shop_evidence_scoped_authenticated_select';
  if not found or policy_row.cmd<>'SELECT' or policy_row.roles<>array['authenticated']::name[]
    or policy_row.with_check is not null
    or policy_row.digest<>'b9e906f129776b94531b89146e4135746800869db13eef14999bc96ca1404033' then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_storage_select_policy_invalid';
  end if;
  if exists(select 1 from pg_catalog.pg_policies p where p.schemaname='storage' and p.tablename='objects'
      and p.policyname not in ('shop_evidence_authenticated_insert','shop_evidence_scoped_authenticated_select')
      and p.roles && array['public','anon','authenticated']::name[])
    or exists(select 1 from pg_catalog.pg_policies p where p.schemaname='storage' and p.tablename='objects'
      and p.cmd in ('UPDATE','DELETE','ALL')) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_storage_policy_is_broader_than_frozen_contract';
  end if;

  select function_spec.function_oid::text into actual_fingerprint
    from (values
    ('private.reject_evidence_immutable_mutation()'::regprocedure,'1e24205522ca4a8a0b9f4ebe1660acd46af8e8d8b277dfb3f035bae15d77c36f'),
    ('private.guard_evidence_record_write()'::regprocedure,'297dd1bc50e259dce24b12305a64b42d4448c5154dafc2092b7db74b0cea89fe'),
    ('private.append_evidence_state_transition()'::regprocedure,'f5217405778ffd2ae825b0e15d00dc792d56d52efb037b385ab57f3cb31140fe'),
    ('private.guard_evidence_review_write()'::regprocedure,'8d531a365c96d8206c9ac73a659f914e9e4c11aa3867f09e5809656ec78f79a0'),
    ('private.guard_evidence_access_audit_write()'::regprocedure,'9e6123969b0b3fff9f0e62aadeef88e7673d06342ba3e12bc8ad36bd6e995838'),
    ('private.evidence_binding_valid(uuid)'::regprocedure,'3840fe5e983205427c4fa02788b00885483f3fd3f817667806384fa7c34e8cc6'),
    ('private.evidence_object_identity_valid(uuid)'::regprocedure,'0aee181a52a5c43db9949e11a0748fdbd5df52a481cf938a10ae61c58bafb5d8'),
    ('private.evidence_read_allowed(text,text)'::regprocedure,'e178aa71c8146810bb6c9a713766505c07bc8a043bfb0a276bf1be8c687d1887'),
    ('private.evidence_upload_allowed(text,text)'::regprocedure,'55540ef322b221693d808a27a01e42f10f40899944352318410c80115fc099fe'),
    ('private.resolve_evidence_subject(text,uuid)'::regprocedure,'212746f59a0dbeb92ab6bc726f9ae125dd95f517fa798e911516982ff5e21817'),
    ('public.create_evidence_upload_intent(uuid,text,uuid)'::regprocedure,'51a1c5075cc85beaf659698e1ce3695ac3efe68e28c36e4e00644a806a117ae2'),
    ('private.lock_evidence_source(uuid)'::regprocedure,'46aae2656ae076002b6a5d8c742ce2e2a64c7bb6d83b038c098c47692a83ffc2'),
    ('public.evidence_finalize_context(uuid,uuid)'::regprocedure,'5b4904054faa1544acc67487a943c23440a52648f283f3047332f8f2d1cb318f'),
    ('public.finalize_evidence(uuid,uuid,uuid,uuid,text,text,text,bigint,text,text,bytea,text)'::regprocedure,'7b5f98198d9871d1804efd10bb950ac927774070144143ed6a4d877ab9836c1b'),
    ('public.evidence_retrieval_handle(uuid)'::regprocedure,'e19bc49542da3a31d2849d05e45952e58f99fc61a19332721b494082fa3e62ff'),
    ('public.review_evidence(uuid,text,text)'::regprocedure,'45c9c79fd8c3f2b1767e213e0a3027ad4079bc01974ed1af2f13055e733f7c59'),
    ('public.revoke_evidence(uuid,text)'::regprocedure,'a77e43ecd9d5516a79c7a98699cbd02bece5834d104579dbee4d84d0a00f396c'),
    ('private.eligible_evidence_for_operation(uuid,uuid,text,integer)'::regprocedure,'9c613862a9bb63317d7f628ef8ac273187e4fbb7d27f99bd5010373948328408'),
    ('public.evidence_cleanup_candidates(integer)'::regprocedure,'20650ca5620493ca559416264b383a612304cceb1741dcbc17e10d71a85f66f4')
  ) as function_spec(function_oid,expected_fingerprint)
  left join pg_catalog.pg_proc p on p.oid=function_spec.function_oid::oid
  where p.oid is null
    or encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') is distinct from function_spec.expected_fingerprint
    or p.prosecdef is distinct from true or pg_catalog.pg_get_userbyid(p.proowner) is distinct from 'postgres'
    or not (coalesce(p.proconfig,array[]::text[]) @> array['search_path=""']::text[])
  limit 1;
  if found then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_function_semantics_invalid:'||actual_fingerprint;
  end if;

  if exists(select 1 from unnest(array[
      'private.reject_evidence_immutable_mutation()'::regprocedure,
      'private.guard_evidence_record_write()'::regprocedure,
      'private.append_evidence_state_transition()'::regprocedure,
      'private.guard_evidence_review_write()'::regprocedure,
      'private.guard_evidence_access_audit_write()'::regprocedure,
      'private.evidence_binding_valid(uuid)'::regprocedure,
      'private.evidence_object_identity_valid(uuid)'::regprocedure,
      'private.resolve_evidence_subject(text,uuid)'::regprocedure,
      'private.lock_evidence_source(uuid)'::regprocedure,
      'private.eligible_evidence_for_operation(uuid,uuid,text,integer)'::regprocedure,
      'private.assert_evidence_capabilities()'::regprocedure
    ]) h(function_oid)
    where has_function_privilege('public',h.function_oid,'EXECUTE')
      or has_function_privilege('anon',h.function_oid,'EXECUTE')
      or has_function_privilege('authenticated',h.function_oid,'EXECUTE')
      or has_function_privilege('service_role',h.function_oid,'EXECUTE')) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',
      detail='evidence_private_helper_acl_invalid';
  end if;
  if not has_function_privilege('authenticated','private.evidence_read_allowed(text,text)','EXECUTE')
    or not has_function_privilege('authenticated','private.evidence_upload_allowed(text,text)','EXECUTE')
    or has_function_privilege('public','private.evidence_read_allowed(text,text)','EXECUTE')
    or has_function_privilege('public','private.evidence_upload_allowed(text,text)','EXECUTE')
    or has_function_privilege('anon','private.evidence_read_allowed(text,text)','EXECUTE')
    or has_function_privilege('anon','private.evidence_upload_allowed(text,text)','EXECUTE')
    or has_function_privilege('service_role','private.evidence_read_allowed(text,text)','EXECUTE')
    or has_function_privilege('service_role','private.evidence_upload_allowed(text,text)','EXECUTE') then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',
      detail='evidence_storage_helper_acl_invalid';
  end if;

  if exists(select 1 from unnest(array['private.evidence_records'::regclass,'private.evidence_kind_registry'::regclass,
      'private.evidence_state_transitions'::regclass,'private.evidence_reviews'::regclass,
      'private.evidence_access_handle_audit'::regclass]) t(relid)
      cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p(privilege)
      where has_table_privilege('anon',t.relid,p.privilege) or has_table_privilege('authenticated',t.relid,p.privilege)
        or has_table_privilege('service_role',t.relid,p.privilege)) then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_private_metadata_acl_invalid';
  end if;
  if not has_function_privilege('authenticated','public.create_evidence_upload_intent(uuid,text,uuid)','EXECUTE')
    or has_function_privilege('anon','public.create_evidence_upload_intent(uuid,text,uuid)','EXECUTE')
    or has_function_privilege('service_role','public.create_evidence_upload_intent(uuid,text,uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.evidence_retrieval_handle(uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.review_evidence(uuid,text,text)','EXECUTE')
    or not has_function_privilege('authenticated','public.revoke_evidence(uuid,text)','EXECUTE')
    or has_function_privilege('anon','public.review_evidence(uuid,text,text)','EXECUTE')
    or has_function_privilege('service_role','public.review_evidence(uuid,text,text)','EXECUTE')
    or has_function_privilege('anon','public.revoke_evidence(uuid,text)','EXECUTE')
    or has_function_privilege('service_role','public.revoke_evidence(uuid,text)','EXECUTE')
    or not has_function_privilege('service_role','public.evidence_finalize_context(uuid,uuid)','EXECUTE')
    or not has_function_privilege('service_role','public.finalize_evidence(uuid,uuid,uuid,uuid,text,text,text,bigint,text,text,bytea,text)','EXECUTE')
    or has_function_privilege('authenticated','public.evidence_finalize_context(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.evidence_finalize_context(uuid,uuid)','EXECUTE')
    or has_function_privilege('authenticated','public.finalize_evidence(uuid,uuid,uuid,uuid,text,text,text,bigint,text,text,bytea,text)','EXECUTE')
    or has_function_privilege('anon','public.finalize_evidence(uuid,uuid,uuid,uuid,text,text,text,bigint,text,text,bytea,text)','EXECUTE')
    or not has_function_privilege('service_role','public.evidence_cleanup_candidates(integer)','EXECUTE')
    or has_function_privilege('authenticated','public.evidence_cleanup_candidates(integer)','EXECUTE') then
    raise exception 'closing_regime_capabilities_incomplete' using errcode='P0001',detail='evidence_rpc_acl_invalid';
  end if;
end;
$function$;
revoke all on function private.assert_evidence_capabilities() from public,anon,authenticated,service_role;

alter function private.assert_closing_regime_capabilities() rename to assert_closing_regime_capabilities_sprint13pre_evidence;
create function private.assert_closing_regime_capabilities()
returns void language plpgsql security definer set search_path = '' as $function$
begin
  perform private.assert_closing_regime_capabilities_sprint13pre_evidence();
  perform private.assert_evidence_capabilities();
end;
$function$;
revoke all on function private.assert_closing_regime_capabilities_sprint13pre_evidence(),
  private.assert_closing_regime_capabilities() from public,anon,authenticated,service_role;
grant execute on function private.assert_closing_regime_capabilities() to service_role;

revoke all on function private.guard_evidence_record_write(),private.append_evidence_state_transition(),
  private.guard_evidence_review_write(),private.guard_evidence_access_audit_write(),
  private.evidence_binding_valid(uuid),private.evidence_object_identity_valid(uuid),
  private.evidence_read_allowed(text,text),private.evidence_upload_allowed(text,text)
  from public,anon,authenticated,service_role;
grant execute on function private.evidence_read_allowed(text,text),private.evidence_upload_allowed(text,text)
  to authenticated;

revoke all on all tables in schema private from public,anon,authenticated,service_role;
revoke all on all sequences in schema private from public,anon,authenticated,service_role;
revoke all on function private.reject_evidence_immutable_mutation() from public,anon,authenticated,service_role;
grant usage on schema private to authenticated,service_role;

commit;
