import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

// This call verifies the explicit project marker, Docker identity/ports, and
// live PostgreSQL system identifier before the mutation transaction is built.
const { DB_URL } = localSupabaseEnvironment();
const dbUrl = new URL(DB_URL);
const dbPassword = decodeURIComponent(dbUrl.password);
dbUrl.password = '';
dbUrl.username = 'supabase_admin';

const mutation = `
do $baseline$
begin
  if not exists(select 1 from pg_catalog.pg_class where oid='storage.objects'::regclass and relrowsecurity) then
    raise exception 'Storage object RLS must start enabled' using errcode='P0002';
  end if;
end;
$baseline$;
begin;
alter table storage.objects disable row level security;
do $mutation$
declare actual_detail text;
begin
  begin
    perform private.assert_evidence_capabilities();
    raise exception 'evidence capability manifest accepted disabled Storage RLS' using errcode='P0002';
  exception when sqlstate 'P0001' then
    get stacked diagnostics actual_detail = pg_exception_detail;
    if actual_detail is distinct from 'evidence_storage_rls_disabled' then
      raise exception 'Storage RLS mutation failed for an unexpected reason' using errcode='P0002';
    end if;
  end;
end;
$mutation$;
rollback;
do $restored$
begin
  if not exists(select 1 from pg_catalog.pg_class where oid='storage.objects'::regclass and relrowsecurity) then
    raise exception 'Storage object RLS did not restore after rollback' using errcode='P0002';
  end if;
end;
$restored$;
create function pg_temp.expect_evidence_capability_failure(expected_detail text)
returns void language plpgsql as $expect$
declare actual_detail text;
begin
  begin
    perform private.assert_evidence_capabilities();
  exception when sqlstate 'P0001' then
    get stacked diagnostics actual_detail = pg_exception_detail;
    if actual_detail is distinct from expected_detail then
      raise exception 'evidence capability mutation failed for %, got %', expected_detail, actual_detail
        using errcode='P0002';
    end if;
    return;
  end;
  raise exception 'evidence capability manifest accepted mutant %', expected_detail using errcode='P0002';
end;
$expect$;
begin;
alter policy shop_evidence_scoped_authenticated_select on storage.objects
  using (bucket_id='shop-evidence' and private.evidence_read_allowed(bucket_id,name));
select pg_temp.expect_evidence_capability_failure('evidence_storage_select_policy_invalid');
alter policy shop_evidence_scoped_authenticated_select on storage.objects
  using (bucket_id='shop-evidence' and private.evidence_read_allowed(bucket_id,name)
    and storage.allow_any_operation(ARRAY['storage.object.get_authenticated','storage.object.list','storage.object.sign']));
select pg_temp.expect_evidence_capability_failure('evidence_storage_select_policy_invalid');
alter policy shop_evidence_scoped_authenticated_select on storage.objects
  using (bucket_id='shop-evidence' and private.evidence_read_allowed(bucket_id,name)
    and storage.allow_any_operation(ARRAY['storage.object.get_authenticated','storage.object.list']));

alter table private.evidence_records drop constraint evidence_kind_subject_fkey;
alter table private.evidence_records add constraint evidence_kind_subject_fkey
  foreign key (kind_code,kind_version) references private.evidence_kind_registry(kind_code,kind_version) on delete restrict;
select pg_temp.expect_evidence_capability_failure('evidence_constraint_columns_invalid:evidence_kind_subject_fkey');
alter table private.evidence_records drop constraint evidence_kind_subject_fkey;
alter table private.evidence_records add constraint evidence_kind_subject_fkey
  foreign key (kind_code,kind_version,canonical_subject_type)
  references private.evidence_kind_registry(kind_code,kind_version,canonical_subject_type) on delete restrict;

alter table private.evidence_records drop constraint evidence_server_object_path_check;
alter table private.evidence_records add constraint evidence_server_object_path_check check (true);
select pg_temp.expect_evidence_capability_failure('evidence_server_object_path_constraint_definition_mismatch');
alter table private.evidence_records drop constraint evidence_server_object_path_check;
alter table private.evidence_records add constraint evidence_server_object_path_check
  check (object_path like 'v1/%');
select pg_temp.expect_evidence_capability_failure('evidence_server_object_path_constraint_definition_mismatch');
alter table private.evidence_records drop constraint evidence_server_object_path_check;
alter table private.evidence_records add constraint evidence_server_object_path_check
  check (object_path='v1/'||shop_id::text||'/'||evidence_id::text||'/'||object_uuid::text);

alter table private.evidence_records drop constraint evidence_uploader_membership_fkey;
alter table private.evidence_records add constraint evidence_uploader_membership_fkey
  foreign key (uploader_user_id) references auth.users(id) on delete restrict;
select pg_temp.expect_evidence_capability_failure('evidence_constraint_columns_invalid:evidence_uploader_membership_fkey');
alter table private.evidence_records drop constraint evidence_uploader_membership_fkey;
alter table private.evidence_records add constraint evidence_uploader_membership_fkey
  foreign key (shop_id,uploader_membership_id,uploader_user_id,uploader_role_snapshot)
  references public.shop_memberships(shop_id,id,user_id,role) on delete restrict;

alter table private.evidence_records drop constraint evidence_operation_fkey;
alter table private.evidence_records add constraint evidence_operation_fkey
  foreign key (shop_id) references public.shops(id) on delete restrict;
select pg_temp.expect_evidence_capability_failure('evidence_constraint_columns_invalid:evidence_operation_fkey');
alter table private.evidence_records drop constraint evidence_operation_fkey;
alter table private.evidence_records add constraint evidence_operation_fkey
  foreign key (shop_id,operation_id) references public.operations(shop_id,operation_id) on delete restrict;

alter table private.evidence_state_transitions drop constraint evidence_transition_actor_shape;
alter table private.evidence_state_transitions add constraint evidence_transition_actor_shape check (true);
select pg_temp.expect_evidence_capability_failure('evidence_transition_actor_shape_constraint_definition_mismatch');
alter table private.evidence_state_transitions drop constraint evidence_transition_actor_shape;
alter table private.evidence_state_transitions add constraint evidence_transition_actor_shape check
  ((actor_kind='user' and actor_user_id is not null) or
    (actor_kind in ('service','system') and actor_user_id is null));

grant execute on function private.resolve_evidence_subject(text,uuid) to authenticated;
select pg_temp.expect_evidence_capability_failure('evidence_private_helper_acl_invalid');
revoke execute on function private.resolve_evidence_subject(text,uuid) from authenticated;

select private.assert_evidence_capabilities();
rollback;
select private.assert_evidence_capabilities();
`;

try {
  execFileSync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', dbUrl.href, '-c', mutation], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PGPASSWORD: dbPassword },
  });
} catch (error) {
  assert.fail(
    `evidence capability mutation failed: ${String(error.stderr ?? error.message).slice(-12000)}`,
  );
}

console.log(
  'Storage RLS, SELECT operation, critical constraint/FK, and helper ACL capability mutations rejected as expected.',
);
