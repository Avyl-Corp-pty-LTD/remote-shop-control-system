begin;

-- Low-risk Sprint 9.1 metadata cleanup, kept forward-only.
create or replace function private.customer_reveal_limits()
returns table(actor_allowed_per_hour integer,customer_allowed_per_hour integer,actor_denied_per_hour integer)
language sql stable set search_path=''
as $function$ select 10,3,20 $function$;

revoke all on function private.reject_credit_truncate(),private.guard_credit_fact_insert() from public,anon,authenticated,service_role;
revoke all on function private.customer_reveal_limits(),private.reject_customer_mutation(),private.reject_customer_truncate(),private.guard_customer_insert(),private.guard_customer_profile_insert(),private.guard_identity_insert() from public,anon,authenticated,service_role;

commit;
