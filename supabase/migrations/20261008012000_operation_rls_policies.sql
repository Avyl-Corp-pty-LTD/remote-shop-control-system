begin;

create policy operations_select_active_members on public.operations for select to authenticated
using (
  exists (
    select 1 from public.shop_memberships m
    where m.shop_id=operations.shop_id and m.user_id=(select auth.uid()) and m.revoked_at is null
      and (m.role='owner'::public.shop_role or operations.actor_user_id=(select auth.uid()))
  )
);

revoke all on table public.operation_types, public.devices, public.operation_payloads, public.operation_dependencies, public.operation_conflicts from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on table public.operations from anon, authenticated, service_role;
grant select on table public.operations to authenticated, service_role;

revoke all on function private.canonical_json_text(jsonb) from public, anon, authenticated;
revoke all on function private.validate_canonical_keys(jsonb) from public, anon, authenticated;
revoke all on function private.parse_operation_envelope(jsonb) from public, anon, authenticated;
revoke all on function private.operation_semantic_hash(jsonb) from public, anon, authenticated;
revoke all on function private.evaluate_operation_dependencies(uuid,jsonb) from public, anon, authenticated;
revoke all on function private.operation_result_json(uuid,uuid,boolean) from public, anon, authenticated;
revoke all on function private.begin_operation(jsonb,text) from public, anon, authenticated;
revoke all on function private.finish_operation(uuid,uuid,text,text,jsonb) from public, anon, authenticated;
revoke all on function private.guard_operation_write() from public, anon, authenticated;
revoke all on function private.guard_operation_payload() from public, anon, authenticated;
revoke all on function private.guard_operation_dependency() from public, anon, authenticated;
revoke all on function private.guard_operation_conflict() from public, anon, authenticated;
revoke all on function private.reject_operation_truncate() from public, anon, authenticated;
revoke all on function private.assert_operation_commit(uuid,uuid) from public, anon, authenticated;
revoke all on function private.check_operation_commit() from public, anon, authenticated;

commit;
