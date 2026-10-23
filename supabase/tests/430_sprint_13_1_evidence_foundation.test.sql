begin;
select no_plan();

select lives_ok($$select private.assert_closing_regime_capabilities()$$,
  'the exact evidence and closing capability manifest accepts the canonical migration');
create function pg_temp.lifecycle_edge_manifest_failure_is_specific()
returns boolean language plpgsql as $function$
declare actual_detail text;
begin
  perform private.assert_closing_regime_capabilities();
  return false;
exception when others then
  get stacked diagnostics actual_detail = pg_exception_detail;
  return actual_detail='evidence_lifecycle_edge_constraint_definition_mismatch';
end;
$function$;
revoke all on function pg_temp.lifecycle_edge_manifest_failure_is_specific() from public;
alter table private.evidence_state_transitions drop constraint evidence_transition_edge_check;
alter table private.evidence_state_transitions add constraint evidence_transition_edge_check check (true);
select ok(pg_temp.lifecycle_edge_manifest_failure_is_specific(),
  'same-name CHECK (true) fails with the lifecycle edge constraint definition mismatch');
alter table private.evidence_state_transitions drop constraint evidence_transition_edge_check;
alter table private.evidence_state_transitions add constraint evidence_transition_edge_check check
  ((from_state='PENDING_UPLOAD' and to_state in ('COMMITTED','EXPIRED','INVALID','REVOKED'))
    or (from_state='COMMITTED' and to_state='REVOKED'));
select ok(pg_temp.lifecycle_edge_manifest_failure_is_specific(),
  'same-name widened PENDING_UPLOAD to REVOKED edge fails with the lifecycle definition mismatch');
alter table private.evidence_state_transitions drop constraint evidence_transition_edge_check;
alter table private.evidence_state_transitions add constraint evidence_transition_edge_check check
  ((from_state='PENDING_UPLOAD' and to_state in ('COMMITTED','EXPIRED','INVALID'))
    or (from_state='COMMITTED' and to_state='REVOKED'));
select lives_ok($$select private.assert_closing_regime_capabilities()$$,
  'restoring the canonical lifecycle graph restores capability acceptance');
create policy evidence_mutation_broad_read_policy on storage.objects
  for select to public using (bucket_id='shop-evidence');
select throws_ok($$select private.assert_evidence_capabilities()$$,'P0001',null,
  'a present but broadened public Storage read policy fails the exact capability manifest');
drop policy evidence_mutation_broad_read_policy on storage.objects;
create policy evidence_mutation_broad_insert_policy on storage.objects
  for insert to public with check (bucket_id='shop-evidence');
select throws_ok($$select private.assert_evidence_capabilities()$$,'P0001',null,
  'a present but broad public Storage insert policy fails the exact capability manifest');
drop policy evidence_mutation_broad_insert_policy on storage.objects;
alter policy shop_evidence_authenticated_insert on storage.objects
  with check (bucket_id='shop-evidence' and private.evidence_upload_allowed(bucket_id,name));
select throws_ok($$select private.assert_evidence_capabilities()$$,'P0001',null,
  'removing the direct-upload operation allowlist fails the exact capability manifest');
alter policy shop_evidence_authenticated_insert on storage.objects
  with check (bucket_id='shop-evidence' and private.evidence_upload_allowed(bucket_id,name)
    and storage.allow_only_operation('storage.object.upload'));
select lives_ok($$select private.assert_evidence_capabilities()$$,
  'restoring the standard-upload-only operation allowlist restores capability acceptance');
alter table private.evidence_state_transitions disable trigger evidence_state_transitions_append_only;
select throws_ok($$select private.assert_evidence_capabilities()$$,'P0001',null,
  'removing the lifecycle append-only trigger fails the capability manifest');
alter table private.evidence_state_transitions enable trigger evidence_state_transitions_append_only;
alter table private.evidence_reviews disable trigger evidence_reviews_append_only;
select throws_ok($$select private.assert_evidence_capabilities()$$,'P0001',null,
  'removing the review append-only trigger fails the capability manifest');
alter table private.evidence_reviews enable trigger evidence_reviews_append_only;
alter table private.evidence_access_handle_audit disable trigger evidence_access_handle_audit_append_only;
select throws_ok($$select private.assert_evidence_capabilities()$$,'P0001',null,
  'removing the access-audit append-only trigger fails the capability manifest');
alter table private.evidence_access_handle_audit enable trigger evidence_access_handle_audit_append_only;
select ok(not has_table_privilege('anon','private.evidence_records','select,insert,update,delete,truncate')
  and not has_table_privilege('authenticated','private.evidence_records','select,insert,update,delete,truncate')
  and not has_table_privilege('service_role','private.evidence_records','select,insert,update,delete,truncate'),
  'evidence metadata is not directly accessible by client or generic service roles');
select ok(not has_table_privilege('anon','private.evidence_state_transitions','select,insert,update,delete,truncate')
  and not has_table_privilege('authenticated','private.evidence_state_transitions','select,insert,update,delete,truncate')
  and not has_table_privilege('anon','private.evidence_reviews','select,insert,update,delete,truncate')
  and not has_table_privilege('authenticated','private.evidence_reviews','select,insert,update,delete,truncate'),
  'state and review history is no more broadly readable than metadata');
select ok((select public is false and file_size_limit=8388608
    and allowed_mime_types @> array['image/jpeg','image/png','application/pdf']
    and array_length(allowed_mime_types,1)=3 from storage.buckets where id='shop-evidence'),
  'evidence bucket is private with exact size and MIME limits');
select is((select count(*)::int from private.evidence_kind_registry),7,'the versioned evidence registry contains the approved Sprint 13.3 kinds');
select is((select string_agg(kind_code||':'||kind_version||':'||canonical_subject_type,',' order by kind_code)
    from private.evidence_kind_registry),
  'correction_support:1:sale_amendment,deposit_slip:1:bank_deposit,local_recovery_claim_support:1:operation,operation_resolution_support:1:operation,operation_resolution_support:2:operation,supplier_invoice:1:purchase,supplier_receipt:1:receipt',
  'Sprint 13.1 evidence mappings remain intact and 13.3 kinds are versioned additively');
select throws_ok($$update private.evidence_kind_registry set review_policy='changed' where kind_code='correction_support' and kind_version=1$$,
  '23514',null,'registry versions reject semantic updates');
select throws_ok($$delete from private.evidence_kind_registry where kind_code='correction_support' and kind_version=1$$,
  '23514',null,'registry versions reject deletion');
select ok((select pg_get_constraintdef(oid) like '%num_nonnulls% = 1%'
    from pg_constraint where conrelid='private.evidence_records'::regclass and conname='evidence_subject_one_of_check'),
  'typed subject columns enforce exactly one canonical subject');
select ok((select attgenerated='s' from pg_attribute where attrelid='private.evidence_records'::regclass and attname='canonical_subject_type'),
  'canonical subject type is derived from typed subject columns');
select ok((select pg_get_constraintdef(oid) like '%source_actor_user_id IS NOT NULL%'
    and pg_get_constraintdef(oid) like '%operation_id IS NOT NULL%'
    from pg_constraint where conrelid='private.evidence_records'::regclass and conname='evidence_subject_provenance_completeness_check'),
  'category CHECK requires complete provenance before any composite FK can match');
select ok((select count(*)::int from pg_constraint where conrelid='private.evidence_records'::regclass and contype='f'
    and conname in ('evidence_sale_amendment_provenance_fkey','evidence_bank_deposit_provenance_fkey',
      'evidence_purchase_provenance_fkey','evidence_receipt_provenance_fkey','evidence_operation_provenance_fkey'))=5,
  'all five subject categories have shop-inclusive composite provenance FKs');
select is((select count(*)::int from pg_constraint where conname in (
    'sale_amendments_evidence_provenance_unique','bank_deposits_evidence_provenance_unique',
    'purchases_evidence_provenance_unique','receipts_evidence_provenance_unique')),
  4,'required additive subject provenance unique keys exist exactly once');
select ok((select pg_get_constraintdef(oid) not like '%UPLOADED%'
    and pg_get_constraintdef(oid) not like '%SUPERSEDED%'
    from pg_constraint where conrelid='private.evidence_records'::regclass and conname='evidence_records_state_check'),
  'lifecycle contains only the five frozen states');
select is((select encode(extensions.digest(pg_get_constraintdef(oid),'sha256'),'hex')
    from pg_constraint where conrelid='private.evidence_state_transitions'::regclass
      and conname='evidence_transition_edge_check' and contype='c'),
  '2242854110eb8d731688fcc56303611bab6cab73dc9c14e66d2cd88eeb16ec8f',
  'lifecycle history has the exact frozen edge graph fingerprint');
select ok(has_function_privilege('authenticated','public.create_evidence_upload_intent(uuid,text,uuid)','execute')
    and has_function_privilege('authenticated','public.review_evidence(uuid,text,text)','execute')
    and has_function_privilege('authenticated','public.revoke_evidence(uuid,text)','execute')
    and has_function_privilege('authenticated','public.evidence_retrieval_handle(uuid)','execute')
    and not has_function_privilege('anon','public.review_evidence(uuid,text,text)','execute')
    and not has_function_privilege('anon','public.revoke_evidence(uuid,text)','execute')
    and not has_function_privilege('authenticated','public.finalize_evidence(uuid,uuid,uuid,uuid,text,text,text,bigint,text,text,bytea,text)','execute')
    and not has_function_privilege('service_role','public.review_evidence(uuid,text,text)','execute')
    and not has_function_privilege('service_role','public.revoke_evidence(uuid,text)','execute'),
  'intent, review, revoke and retrieval grants are narrow; privileged finalization stays server-only');
select ok((select count(*)::int from pg_policies where schemaname='storage' and tablename='objects'
    and policyname='shop_evidence_authenticated_insert' and cmd='INSERT')=1
    and (select with_check like '%storage.allow_only_operation(''storage.object.upload''::text)%'
      from pg_policies where schemaname='storage' and tablename='objects'
        and policyname='shop_evidence_authenticated_insert')
    and not exists(select 1 from pg_policies where schemaname='storage' and tablename='objects'
      and policyname='shop_evidence_authenticated_update')
    and not exists(select 1 from pg_policies where schemaname='storage' and tablename='objects'
      and policyname='shop_evidence_authenticated_delete'),
  'Storage has the exact narrow INSERT and SELECT policies, with no update/delete policies');
select is((select count(*)::int from private.eligible_evidence_for_operation(
    'ffffffff-ffff-4fff-8fff-ffffffffffff','ffffffff-ffff-4fff-8fff-ffffffffffff','correction_support',1)),
  0,'eligibility helper fails closed for an empty operation evidence set');

select set_config('avyl.evidence_write','intent',true);
select throws_ok($$insert into private.evidence_records
  (evidence_id,shop_id,uploader_user_id,uploader_role_snapshot,uploader_membership_id,request_id,
   kind_code,kind_version,operation_id,event_session_id,shop_session_id,source_actor_user_id,source_actor_role,
   sale_amendment_subject_id,object_uuid,object_path,created_at,expires_at)
  values('43100000-0000-4000-8000-000000000001','43200000-0000-4000-8000-000000000001',
    '43300000-0000-4000-8000-000000000001','owner','43400000-0000-4000-8000-000000000001',
    '43500000-0000-4000-8000-000000000001','correction_support',1,'43600000-0000-4000-8000-000000000001',
    null,null,'43700000-0000-4000-8000-000000000001','worker','43800000-0000-4000-8000-000000000001',
    '43900000-0000-4000-8000-000000000001',
    'v1/43200000-0000-4000-8000-000000000001/43100000-0000-4000-8000-000000000001/43900000-0000-4000-8000-000000000001',
    '2026-01-01T00:00:00Z','2026-01-01T00:30:00Z')$$,'23514',null,
  'sale amendment with NULL event-session provenance is rejected before FK matching');
select throws_ok($$insert into private.evidence_records
  (evidence_id,shop_id,uploader_user_id,uploader_role_snapshot,uploader_membership_id,request_id,
   kind_code,kind_version,operation_id,event_session_id,shop_session_id,source_actor_user_id,
   bank_deposit_subject_id,object_uuid,object_path,created_at,expires_at)
  values('44100000-0000-4000-8000-000000000001','44200000-0000-4000-8000-000000000001',
    '44300000-0000-4000-8000-000000000001','owner','44400000-0000-4000-8000-000000000001',
    '44500000-0000-4000-8000-000000000001','deposit_slip',1,'44600000-0000-4000-8000-000000000001',
    null,'44700000-0000-4000-8000-000000000001',null,'44800000-0000-4000-8000-000000000001',
    '44900000-0000-4000-8000-000000000001',
    'v1/44200000-0000-4000-8000-000000000001/44100000-0000-4000-8000-000000000001/44900000-0000-4000-8000-000000000001',
    '2026-01-01T00:00:00Z','2026-01-01T00:30:00Z')$$,'23502',null,
  'bank deposit with NULL source actor is rejected by a non-null provenance column');
select throws_ok($$insert into private.evidence_records
  (evidence_id,shop_id,uploader_user_id,uploader_role_snapshot,uploader_membership_id,request_id,
   kind_code,kind_version,operation_id,event_session_id,shop_session_id,source_actor_user_id,
   receipt_subject_id,object_uuid,object_path,created_at,expires_at)
  values('45100000-0000-4000-8000-000000000001','45200000-0000-4000-8000-000000000001',
    '45300000-0000-4000-8000-000000000001','owner','45400000-0000-4000-8000-000000000001',
    '45500000-0000-4000-8000-000000000001','supplier_receipt',1,'45600000-0000-4000-8000-000000000001',
    null,null,'45700000-0000-4000-8000-000000000001','45800000-0000-4000-8000-000000000001',
    '45900000-0000-4000-8000-000000000001',
    'v1/45200000-0000-4000-8000-000000000001/45100000-0000-4000-8000-000000000001/45900000-0000-4000-8000-000000000001',
    '2026-01-01T00:00:00Z','2026-01-01T00:30:00Z')$$,'23514',null,
  'receipt with NULL shop-session provenance is rejected before FK matching');
select throws_ok($$insert into private.evidence_records
  (evidence_id,shop_id,uploader_user_id,uploader_role_snapshot,uploader_membership_id,request_id,
   kind_code,kind_version,operation_id,event_session_id,shop_session_id,source_actor_user_id,source_actor_role,
   operation_subject_id,object_uuid,object_path,created_at,expires_at)
  values('46100000-0000-4000-8000-000000000001','46200000-0000-4000-8000-000000000001',
    '46300000-0000-4000-8000-000000000001','owner','46400000-0000-4000-8000-000000000001',
    '46500000-0000-4000-8000-000000000001','operation_resolution_support',1,'46600000-0000-4000-8000-000000000001',
    null,'46700000-0000-4000-8000-000000000001','46800000-0000-4000-8000-000000000001','worker',
    '46900000-0000-4000-8000-000000000001','46a00000-0000-4000-8000-000000000001',
    'v1/46200000-0000-4000-8000-000000000001/46100000-0000-4000-8000-000000000001/46a00000-0000-4000-8000-000000000001',
    '2026-01-01T00:00:00Z','2026-01-01T00:30:00Z')$$,'23514',null,
  'operation subject cannot differ from operation provenance');

select throws_ok($$insert into private.evidence_records
  (evidence_id,shop_id,uploader_user_id,uploader_role_snapshot,uploader_membership_id,request_id,
   kind_code,kind_version,operation_id,shop_session_id,source_actor_user_id,
   purchase_subject_id,object_uuid,object_path,created_at,expires_at)
  values('47100000-0000-4000-8000-000000000001','47200000-0000-4000-8000-000000000001',
    '47300000-0000-4000-8000-000000000001','owner','47400000-0000-4000-8000-000000000001',
    '47500000-0000-4000-8000-000000000001','supplier_invoice',1,null,
    '47700000-0000-4000-8000-000000000001','47800000-0000-4000-8000-000000000001',
    '47900000-0000-4000-8000-000000000001','47a00000-0000-4000-8000-000000000001',
    'v1/47200000-0000-4000-8000-000000000001/47100000-0000-4000-8000-000000000001/47a00000-0000-4000-8000-000000000001',
    '2026-01-01T00:00:00Z','2026-01-01T00:30:00Z')$$,'23502',null,
  'purchase subject with NULL operation provenance is rejected');
select throws_ok($$insert into private.evidence_records
  (evidence_id,shop_id,uploader_user_id,uploader_role_snapshot,uploader_membership_id,request_id,
   kind_code,kind_version,operation_id,event_session_id,source_actor_user_id,source_actor_role,
   sale_amendment_subject_id,object_uuid,object_path,created_at,expires_at)
  values('48100000-0000-4000-8000-000000000001','48200000-0000-4000-8000-000000000001',
    '48300000-0000-4000-8000-000000000001','owner','48400000-0000-4000-8000-000000000001',
    '48500000-0000-4000-8000-000000000001','correction_support',1,null,
    '48700000-0000-4000-8000-000000000001','48800000-0000-4000-8000-000000000001','worker',
    '48900000-0000-4000-8000-000000000001','48a00000-0000-4000-8000-000000000001',
    'v1/48200000-0000-4000-8000-000000000001/48100000-0000-4000-8000-000000000001/48a00000-0000-4000-8000-000000000001',
    '2026-01-01T00:00:00Z','2026-01-01T00:30:00Z')$$,'23502',null,
  'sale amendment subject with NULL operation provenance is rejected');
select throws_ok($$insert into private.evidence_records
  (evidence_id,shop_id,uploader_user_id,uploader_role_snapshot,uploader_membership_id,request_id,
   kind_code,kind_version,operation_id,shop_session_id,source_actor_user_id,
   operation_subject_id,object_uuid,object_path,created_at,expires_at)
  values('49100000-0000-4000-8000-000000000001','49200000-0000-4000-8000-000000000001',
    '49300000-0000-4000-8000-000000000001','owner','49400000-0000-4000-8000-000000000001',
    '49500000-0000-4000-8000-000000000001','operation_resolution_support',1,
    '49600000-0000-4000-8000-000000000001','49700000-0000-4000-8000-000000000001',
    '49800000-0000-4000-8000-000000000001','49600000-0000-4000-8000-000000000001',
    '49a00000-0000-4000-8000-000000000001',
    'v1/49200000-0000-4000-8000-000000000001/49100000-0000-4000-8000-000000000001/49a00000-0000-4000-8000-000000000001',
    '2026-01-01T00:00:00Z','2026-01-01T00:30:00Z')$$,'23514',null,
  'operation subject with NULL source actor role is rejected by category completeness CHECK');

select * from finish();
rollback;
