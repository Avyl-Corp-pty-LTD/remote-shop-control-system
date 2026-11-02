begin;

-- The operation policy is part of the existing Sprint 13C closing capability
-- manifest. Pin the narrowly extended policy after proving the pre-change
-- fingerprint and migration boundary. The other capability entries stay fixed.
do $sprint_3d_operation_policy_repin$
declare
  source text;
  old_hash constant text:='4d1f7fabcbf63aeb86445e1fb38a4a2bd55962cf94cd0b80821150faaeb4540b';
  expected_hash constant text:='38347aea12bfb97130efd9304bec5418f2c7f25c27cf34831c1d443fbbe77470';
  actual_hash text;
  saved_owner oid;
  saved_secdef boolean;
  saved_config text[];
  saved_acl aclitem[];
  after_owner oid;
  after_secdef boolean;
  after_config text[];
  after_acl aclitem[];
  policy_owner oid;
  policy_secdef boolean;
  policy_config text[];
  policy_acl aclitem[];
  policy_after_owner oid;
  policy_after_secdef boolean;
  policy_after_config text[];
  policy_after_acl aclitem[];
begin
  if current_setting('server_version_num')::integer / 10000<>17
     or (select count(*) from supabase_migrations.schema_migrations)<>178
     or (select max(version) from supabase_migrations.schema_migrations)<>'20261106150000'
     or exists(select 1 from supabase_migrations.schema_migrations where version>'20261106150000') then
    raise exception 'sprint_3d_operation_policy_repin_precondition_failed' using errcode='P0001';
  end if;
  if exists(select 1 from (values
       ('20261106090000','phase_2_sprint_3c_off_session_owner_expenses'),
       ('20261106100000','phase_2_sprint_3c_off_session_expense_readers'),
       ('20261106110000','phase_2_sprint_3c_c1c7_manifest_repin'),
       ('20261106120000','phase_2_sprint_3c_operation_policy_capability_repin'),
       ('20261106130000','phase_2_sprint_3d_owner_expense_corrections'),
       ('20261106140000','phase_2_sprint_3d_owner_expense_correction_readers'),
       ('20261106150000','phase_2_sprint_3d_c1c7_manifest_repin')
     ) required(version,name)
     left join supabase_migrations.schema_migrations applied using(version)
     where applied.version is null or applied.name is distinct from required.name) then
    raise exception 'sprint_3d_operation_policy_repin_predecessor_mismatch' using errcode='P0001';
  end if;

  actual_hash:=encode(extensions.digest(
    pg_catalog.pg_get_functiondef('private.operation_execution_policy(text,integer)'::regprocedure),
    'sha256'),'hex');
  if actual_hash is distinct from expected_hash then
    raise exception 'sprint_3d_operation_policy_fingerprint_mismatch' using errcode='P0001',detail=actual_hash;
  end if;

  select p.proowner,p.prosecdef,p.proconfig,p.proacl
    into policy_owner,policy_secdef,policy_config,policy_acl
  from pg_catalog.pg_proc p
  where p.oid='private.operation_execution_policy(text,integer)'::regprocedure;
  if policy_owner is distinct from 'postgres'::regrole::oid
     or policy_secdef is distinct from false
     or policy_config is distinct from array['search_path=""']::text[]
     or policy_acl is distinct from '{postgres=X/postgres}'::aclitem[] then
    raise exception 'sprint_3d_operation_policy_security_precondition_failed' using errcode='P0001';
  end if;

  select p.proowner,p.prosecdef,p.proconfig,p.proacl into saved_owner,saved_secdef,saved_config,saved_acl
    from pg_catalog.pg_proc p where p.oid='private.assert_sprint13c_capabilities()'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  if pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_hash,''))<>64 then
    raise exception 'sprint_3d_operation_policy_assertion_anchor_mismatch' using errcode='P0001';
  end if;

  execute pg_catalog.replace(source,old_hash,expected_hash);

  select p.proowner,p.prosecdef,p.proconfig,p.proacl into after_owner,after_secdef,after_config,after_acl
    from pg_catalog.pg_proc p where p.oid='private.assert_sprint13c_capabilities()'::regprocedure;
  select p.proowner,p.prosecdef,p.proconfig,p.proacl
    into policy_after_owner,policy_after_secdef,policy_after_config,policy_after_acl
  from pg_catalog.pg_proc p
  where p.oid='private.operation_execution_policy(text,integer)'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  if after_owner is distinct from saved_owner or after_secdef is distinct from saved_secdef
     or after_config is distinct from saved_config or after_acl is distinct from saved_acl
     or policy_after_owner is distinct from policy_owner
     or policy_after_secdef is distinct from policy_secdef
     or policy_after_config is distinct from policy_config
     or policy_after_acl is distinct from policy_acl
     or pg_catalog.strpos(source,expected_hash)=0
     or pg_catalog.strpos(source,old_hash)>0 then
    raise exception 'sprint_3d_operation_policy_repin_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13c_capabilities();
end
$sprint_3d_operation_policy_repin$;

commit;
