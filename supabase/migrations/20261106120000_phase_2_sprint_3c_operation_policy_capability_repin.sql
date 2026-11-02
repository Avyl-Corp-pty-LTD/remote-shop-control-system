begin;

-- The operation policy is part of the existing Sprint 13C closing capability
-- manifest. Pin the narrowly extended policy after proving the pre-change
-- fingerprint and migration boundary. The other capability entries stay fixed.
do $sprint_3c_operation_policy_repin$
declare
  source text;
  old_hash constant text:='344ea612e48656e1028cdd74ebe390bc069526ea01e2c9a153456faeca452367';
  expected_hash constant text:='4d1f7fabcbf63aeb86445e1fb38a4a2bd55962cf94cd0b80821150faaeb4540b';
  actual_hash text;
  saved_owner oid;
  saved_secdef boolean;
  saved_config text[];
  saved_acl aclitem[];
  after_owner oid;
  after_secdef boolean;
  after_config text[];
  after_acl aclitem[];
begin
  if current_setting('server_version_num')::integer / 10000<>17
     or (select max(version) from supabase_migrations.schema_migrations)<>'20261106110000'
     or exists(select 1 from supabase_migrations.schema_migrations where version>'20261106110000') then
    raise exception 'sprint_3c_operation_policy_repin_precondition_failed' using errcode='P0001';
  end if;
  if exists(select 1 from (values
       ('20261106090000','phase_2_sprint_3c_off_session_owner_expenses'),
       ('20261106100000','phase_2_sprint_3c_off_session_expense_readers'),
       ('20261106110000','phase_2_sprint_3c_c1c7_manifest_repin')
     ) required(version,name)
     left join supabase_migrations.schema_migrations applied using(version)
     where applied.version is null or applied.name is distinct from required.name) then
    raise exception 'sprint_3c_operation_policy_repin_predecessor_mismatch' using errcode='P0001';
  end if;

  actual_hash:=encode(extensions.digest(
    pg_catalog.pg_get_functiondef('private.operation_execution_policy(text,integer)'::regprocedure),
    'sha256'),'hex');
  if actual_hash is distinct from expected_hash then
    raise exception 'sprint_3c_operation_policy_fingerprint_mismatch' using errcode='P0001',detail=actual_hash;
  end if;

  select p.proowner,p.prosecdef,p.proconfig,p.proacl into saved_owner,saved_secdef,saved_config,saved_acl
    from pg_catalog.pg_proc p where p.oid='private.assert_sprint13c_capabilities()'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  if pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,old_hash,''))<>64 then
    raise exception 'sprint_3c_operation_policy_assertion_anchor_mismatch' using errcode='P0001';
  end if;

  execute pg_catalog.replace(source,old_hash,expected_hash);

  select p.proowner,p.prosecdef,p.proconfig,p.proacl into after_owner,after_secdef,after_config,after_acl
    from pg_catalog.pg_proc p where p.oid='private.assert_sprint13c_capabilities()'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure);
  if after_owner is distinct from saved_owner or after_secdef is distinct from saved_secdef
     or after_config is distinct from saved_config or after_acl is distinct from saved_acl
     or pg_catalog.strpos(source,expected_hash)=0
     or pg_catalog.strpos(source,old_hash)>0 then
    raise exception 'sprint_3c_operation_policy_repin_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13c_capabilities();
end
$sprint_3c_operation_policy_repin$;

commit;
