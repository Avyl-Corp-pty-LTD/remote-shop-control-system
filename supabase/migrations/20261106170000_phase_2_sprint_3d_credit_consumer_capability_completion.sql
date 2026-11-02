begin;

-- The S3D operation commit assertion now proves that correction operations
-- create no credit facts. Keep the existing credit-consumer registry exact.
do $preflight$
begin
  if current_setting('server_version_num')::integer/10000<>17
    or (select count(*) from supabase_migrations.schema_migrations)<>179
    or (select max(version) from supabase_migrations.schema_migrations)<>'20261106160000'
    or exists(select 1 from supabase_migrations.schema_migrations where version>'20261106160000')
    or exists(select 1 from (values
      ('20261106130000','phase_2_sprint_3d_owner_expense_corrections'),
      ('20261106140000','phase_2_sprint_3d_owner_expense_correction_readers'),
      ('20261106150000','phase_2_sprint_3d_c1c7_manifest_repin'),
      ('20261106160000','phase_2_sprint_3d_operation_policy_capability_repin')
    ) required(version,name)
    left join supabase_migrations.schema_migrations applied using(version)
    where applied.version is null or applied.name is distinct from required.name)
    or (select count(*) from private.credit_consumer_registry
      where consumer_signature in ('private.assert_operation_commit(uuid,uuid)','private.check_operation_commit()'))<>0
    or (select encode(extensions.digest(pg_catalog.pg_get_functiondef(
      'private.assert_sprint13_2a_capabilities()'::regprocedure),'sha256'),'hex'))
      is distinct from '47cbba73224f9008b404e365aa947873c401500ddca9feed20059d4be7f8a207'
    or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'sprint_3d_credit_registry_precondition_failed' using errcode='P0001';
  end if;
end
$preflight$;

insert into private.credit_consumer_registry(consumer_signature,classification) values
  ('private.assert_operation_commit(uuid,uuid)','trusted_guard'),
  ('private.check_operation_commit()','trusted_guard');

do $registry_repin$
declare source text; anchor text; replacement text; before_hash text;
  saved_owner oid; saved_secdef boolean; saved_config text[]; saved_acl aclitem[];
  after_owner oid; after_secdef boolean; after_config text[]; after_acl aclitem[];
begin
  select p.proowner,p.prosecdef,p.proconfig,p.proacl
    into saved_owner,saved_secdef,saved_config,saved_acl
  from pg_catalog.pg_proc p where p.oid='private.assert_sprint13_2a_capabilities()'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  before_hash:=encode(extensions.digest(source,'sha256'),'hex');
  if before_hash is distinct from '47cbba73224f9008b404e365aa947873c401500ddca9feed20059d4be7f8a207'
    or saved_owner is distinct from 'postgres'::regrole::oid or saved_secdef is distinct from true
    or saved_config is distinct from array['search_path=""']::text[]
    or saved_acl is distinct from '{postgres=X/postgres}'::aclitem[] then
    raise exception 'sprint_3d_credit_registry_assertion_precondition_failed' using errcode='P0001';
  end if;

  anchor:=$anchor$        "private.assert_customer_credit_ledger(uuid,uuid)":"canonical_helper"$anchor$;
  replacement:=anchor||E',\n        "private.assert_operation_commit(uuid,uuid)":"trusted_guard"';
  if pg_catalog.strpos(source,anchor)=0 or
    pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))<>pg_catalog.length(anchor) then
    raise exception 'sprint_3d_credit_registry_assertion_anchor_one_failed' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,anchor,replacement);

  anchor:=$anchor$        "private.check_cash_operation_commit()":"trusted_guard"$anchor$;
  replacement:=anchor||E',\n        "private.check_operation_commit()":"trusted_guard"';
  if pg_catalog.strpos(source,anchor)=0 or
    pg_catalog.length(source)-pg_catalog.length(pg_catalog.replace(source,anchor,''))<>pg_catalog.length(anchor) then
    raise exception 'sprint_3d_credit_registry_assertion_anchor_two_failed' using errcode='P0001';
  end if;
  source:=pg_catalog.replace(source,anchor,replacement);
  execute source;

  select p.proowner,p.prosecdef,p.proconfig,p.proacl
    into after_owner,after_secdef,after_config,after_acl
  from pg_catalog.pg_proc p where p.oid='private.assert_sprint13_2a_capabilities()'::regprocedure;
  source:=pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure);
  if encode(extensions.digest(source,'sha256'),'hex') is distinct from
       'f9a4c4c99c71a40505dea44649cba2e1c3272220bc7d88c4e2da3dc3e39adae8'
    or after_owner is distinct from saved_owner or after_secdef is distinct from saved_secdef
    or after_config is distinct from saved_config or after_acl is distinct from saved_acl
    or not rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) then
    raise exception 'sprint_3d_credit_registry_repin_postcondition_failed' using errcode='P0001';
  end if;
  perform private.assert_sprint13_2a_capabilities();
  perform private.assert_sprint13c_capabilities();
end
$registry_repin$;

commit;
