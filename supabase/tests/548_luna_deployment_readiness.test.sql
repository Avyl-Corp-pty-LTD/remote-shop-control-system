begin;
select no_plan();

-- Deployment readiness reader: every platform prerequisite of the closing regime is reported separately, without
-- raising, and the installer sees it when approving the first Owner.

set local session_replication_role = replica;
truncate public.shops cascade;
delete from auth.users;
insert into private.luna_first_owner_bootstrap(singleton, status) values (true, 'uninitialized') on conflict do nothing;
update private.luna_first_owner_bootstrap
  set status = 'uninitialized', owner_email = null, owner_user_id = null, invitation_expires_at = null where singleton;
delete from private.luna_shop_access_events where event_code like 'first_owner_registration_%';
set local session_replication_role = origin;

-- Privilege surface ------------------------------------------------------------------------------------------
select ok(has_function_privilege('service_role','public.luna_deployment_readiness_v1()','execute')
  and not has_function_privilege('authenticated','public.luna_deployment_readiness_v1()','execute')
  and not has_function_privilege('anon','public.luna_deployment_readiness_v1()','execute'),
  'the readiness reader is callable by service_role only');
select ok(not has_function_privilege('service_role','private.luna_closing_readiness_v1()','execute')
  and not has_function_privilege('authenticated','private.luna_closing_readiness_v1()','execute'),
  'the private implementation is not callable by any API role');
select ok((select bool_and(prosecdef and proconfig @> array['search_path=""'] and provolatile = 's') from pg_proc where oid in (
  'private.luna_closing_readiness_v1()'::regprocedure,'public.luna_deployment_readiness_v1()'::regprocedure)),
  'both functions are STABLE SECURITY DEFINER with an empty search_path (so the reader cannot write)');

-- Healthy deployment ---------------------------------------------------------------------------------------------
create temporary table r_ok as select private.luna_closing_readiness_v1() r;
select is((select r->>'ready' from r_ok),'true','a correctly provisioned deployment reports ready');
select is((select jsonb_agg(c->>'check' order by c->>'check') from r_ok, jsonb_array_elements(r->'checks') c),
  '["closing_regime_semantics","finite_role_timeouts","privilege_and_rls_boundaries","sale_correction_pins"]'::jsonb,
  'four prerequisite groups are reported separately');
select is((select count(*)::integer from r_ok, jsonb_array_elements(r->'checks') c where (c->>'ok')::boolean),4,'all four pass');
select ok((select r->'shops' ? 'total' and r->'shops' ? 'closingActivated' and r ? 'gateEnabled' from r_ok),'it also reports the gate and shop activation counts for the installer');

-- A failing timeout is reported alone, with its remedy, and does not mask the others -------------------------------
alter role authenticator set statement_timeout = '60s';
create temporary table r_bad as select private.luna_closing_readiness_v1() r;
select is((select r->>'ready' from r_bad),'false','a 60s authenticator timeout makes the deployment not ready');
select is((select jsonb_agg(c->>'check') from r_bad, jsonb_array_elements(r->'checks') c where not (c->>'ok')::boolean),'["finite_role_timeouts"]'::jsonb,
  'only the timeout check fails; the other three still report ok');
select is((select c->>'detail' from r_bad, jsonb_array_elements(r->'checks') c where c->>'check'='finite_role_timeouts'),'authenticator.statement_timeout=unbounded_or_over_8s','the exact failing role setting is named');
select ok((select c->>'remedy' from r_bad, jsonb_array_elements(r->'checks') c where c->>'check'='finite_role_timeouts') like '%8s%','the remedy names the required value');
alter role authenticator set statement_timeout = '8s';
select is(private.luna_closing_readiness_v1()->>'ready','true','restoring the setting restores ready (and the enforcing assertion still passes)');
select lives_ok($$select private.assert_closing_regime_capabilities()$$,'the production assertion is unchanged and passes');

-- A mutated pin in either guard is reported by its own check, not hidden behind the other ----------------------------
do $mut$
declare s text; d text;
begin
  s := pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  d := '9efdd6b45aaa4ac079b735128711270166f82c00d07cb922da666c17abf265a9';
  if pg_catalog.strpos(s, d) = 0 then raise exception 'pin missing'; end if;
  execute pg_catalog.replace(s, d, repeat('0', 64));
end $mut$;
create temporary table r_13c as select private.luna_closing_readiness_v1() r;
select ok((select coalesce(jsonb_agg(c->>'check'), '[]'::jsonb) from r_13c, jsonb_array_elements(r->'checks') c where not (c->>'ok')::boolean) @> '["sale_correction_pins"]'::jsonb,
  'a wrong sale-correction pin is reported under sale_correction_pins (the closing chain also reaches it)');
select ok((select bool_and((c->>'ok')::boolean) from r_13c, jsonb_array_elements(r->'checks') c where c->>'check' in ('privilege_and_rls_boundaries','finite_role_timeouts')),
  'the unrelated privilege and timeout checks still report ok');
do $mut2$
declare s text; d text;
begin
  s := pg_catalog.pg_get_functiondef('private.assert_closing_regime_capabilities_sprint13pre()'::regprocedure);
  d := '9efdd6b45aaa4ac079b735128711270166f82c00d07cb922da666c17abf265a9';
  if pg_catalog.strpos(s, d) = 0 then raise exception 'pin missing'; end if;
  execute pg_catalog.replace(s, d, repeat('1', 64));
end $mut2$;
create temporary table r_both as select private.luna_closing_readiness_v1() r;
select is((select jsonb_agg(c->>'check' order by c->>'check') from r_both, jsonb_array_elements(r->'checks') c where not (c->>'ok')::boolean),
  '["closing_regime_semantics","sale_correction_pins"]'::jsonb,'with both pins wrong BOTH are reported, neither masks the other');
select throws_ok($$select private.assert_closing_regime_capabilities()$$,'P0001',null,'and the production assertion still refuses (nothing is weakened)');

-- Installer approval reports readiness --------------------------------------------------------------------------------
select is(private.luna_authorize_first_owner_v1('readiness-owner@example.test', interval '1 day')->>'ok','true',
  'the installer approval still succeeds when a pin is wrong (it only reports)');
select is((private.luna_authorize_first_owner_v1('readiness-owner@example.test', interval '1 day')->'readiness'->>'ready'),'false',
  'the approval result carries readiness=false while the guards are broken');
select is((private.luna_authorize_first_owner_v1('readiness-owner@example.test', interval '1 day')->'readiness'->'checks'->0->>'check'),'closing_regime_semantics',
  'and names the failing checks to the installer');
select is((select ownerEmail from (select private.luna_authorize_first_owner_v1('readiness-owner@example.test', interval '1 day')->>'ownerEmail' ownerEmail) x),'readiness-owner@example.test',
  'the existing approval fields are unchanged');
select * from finish();
rollback;
