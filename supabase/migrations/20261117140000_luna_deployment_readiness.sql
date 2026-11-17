begin;

-- Read-only deployment readiness for the closing regime (CEO-approved improvement).
--
-- The closing regime depends on platform prerequisites: pinned integrity guards, privilege and RLS boundaries and
-- finite role timeouts (statement_timeout <= 8s for authenticator, authenticated and service_role, and
-- lock_timeout <= 8s for authenticator). Today a miss surfaces inside the first Owner's "create shop" step. This
-- reader reports each prerequisite SEPARATELY (so one failure cannot mask another) without raising, names the
-- remedy, and is reported when the installer approves the first Owner, so a mis-provisioned deployment is found
-- before the Owner registers. No requirement is relaxed: every check is the production assertion itself.

create or replace function private.luna_closing_readiness_v1() returns jsonb
language plpgsql stable security definer set search_path = '' as $function$
declare checks jsonb := '[]'::jsonb; detail text;
begin
  begin perform private.assert_closing_regime_capabilities_pre_sprint133();
        checks := checks || jsonb_build_object('check', 'closing_regime_semantics', 'ok', true);
  exception when others then get stacked diagnostics detail = pg_exception_detail;
        checks := checks || jsonb_build_object('check', 'closing_regime_semantics', 'ok', false, 'detail', coalesce(detail, sqlerrm)); end;
  begin perform private.assert_sprint13c_capabilities();
        checks := checks || jsonb_build_object('check', 'sale_correction_pins', 'ok', true);
  exception when others then get stacked diagnostics detail = pg_exception_detail;
        checks := checks || jsonb_build_object('check', 'sale_correction_pins', 'ok', false, 'detail', coalesce(detail, sqlerrm)); end;
  begin perform private.assert_sprint13_3_capabilities();
        checks := checks || jsonb_build_object('check', 'privilege_and_rls_boundaries', 'ok', true);
  exception when others then get stacked diagnostics detail = pg_exception_detail;
        checks := checks || jsonb_build_object('check', 'privilege_and_rls_boundaries', 'ok', false, 'detail', coalesce(detail, sqlerrm)); end;
  begin perform private.assert_sprint13_3_1_finite_timeout_contract();
        checks := checks || jsonb_build_object('check', 'finite_role_timeouts', 'ok', true);
  exception when others then get stacked diagnostics detail = pg_exception_detail;
        checks := checks || jsonb_build_object('check', 'finite_role_timeouts', 'ok', false, 'detail', coalesce(detail, sqlerrm),
          'remedy', 'ALTER ROLE <role> SET statement_timeout = ''8s'' for authenticator, authenticated and service_role, and lock_timeout to 8s or less for authenticator'); end;
  return jsonb_build_object(
    'ready', not exists(select 1 from jsonb_array_elements(checks) c where not (c->>'ok')::boolean),
    'gateEnabled', exists(select 1 from public.closing_regime_activation_gate g where g.id),
    'shops', jsonb_build_object('total', (select count(*) from public.shops),
      'closingActivated', (select count(*) from public.closing_regime_activations)),
    'checks', checks);
end $function$;
revoke all on function private.luna_closing_readiness_v1() from public, anon, authenticated, service_role;

create or replace function public.luna_deployment_readiness_v1() returns jsonb
language sql stable security definer set search_path = '' as $$ select private.luna_closing_readiness_v1() $$;
revoke all on function public.luna_deployment_readiness_v1() from public, anon, authenticated;
grant execute on function public.luna_deployment_readiness_v1() to service_role;

-- Report readiness when the installer approves the first Owner (private function, installer-only).
do $approval_readiness$
declare s text; marker text; n integer;
begin
  s := pg_catalog.pg_get_functiondef('private.luna_authorize_first_owner_v1(text,interval)'::regprocedure);
  if pg_catalog.strpos(s, 'luna_closing_readiness_v1') = 0 then
    marker := E'  return jsonb_build_object(''ok'', true, ''ownerEmail'', normalized_email, ''expiresAt'', expires_at);\n';
    n := (pg_catalog.length(s) - pg_catalog.length(pg_catalog.replace(s, marker, ''))) / pg_catalog.length(marker);
    if n <> 1 then raise exception 'first-owner approval anchor: expected 1, found %', n using errcode = 'P0001'; end if;
    execute pg_catalog.replace(s, marker,
      E'  return jsonb_build_object(''ok'', true, ''ownerEmail'', normalized_email, ''expiresAt'', expires_at,\n'
      || E'    ''readiness'', private.luna_closing_readiness_v1());\n');
  end if;
end $approval_readiness$;

commit;
