-- Read-only local RCSS security snapshot after 13.3h (PostgreSQL 17.11).
select current_setting('server_version') as pg,count(*) as migration_count,min(version) as first_version,max(version) as last_version from supabase_migrations.schema_migrations;
select rcss_resolution.resolution_boundary_manifest() as graph_sha256,rcss_resolution.resolution_boundary_intact() as graph_intact;
select rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) as c4_membership_shape;
select rolname,rolsuper,rolcreaterole,rolcreatedb,rolreplication,rolbypassrls,rolinherit from pg_roles where rolname in ('postgres','supabase_admin','rcss_resolution_writer') order by rolname;
select member.rolname member,role.rolname role,grantor.rolname grantor,m.admin_option,m.inherit_option,m.set_option from pg_auth_members m join pg_roles role on role.oid=m.roleid join pg_roles member on member.oid=m.member join pg_roles grantor on grantor.oid=m.grantor where role.rolname='rcss_resolution_writer' order by member,grantor;
select p.oid::regprocedure function_name,r.rolname owner,p.prosecdef,p.proconfig,p.proacl::text acl from pg_proc p join pg_roles r on r.oid=p.proowner where p.oid in ('public.resolution_verify(jsonb)'::regprocedure,'public.resolution_acknowledge(jsonb)'::regprocedure,'public.resolution_withdraw(jsonb)'::regprocedure,'public.recovery_claim_submit(jsonb)'::regprocedure);
select count(*) as column_acls_on_resolution_tables from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='rcss_resolution' and c.relname in ('local_recovery_claims','local_recovery_claim_payloads','resolution_records','resolution_dispositions','resolution_links') and a.attnum>0 and not a.attisdropped and a.attacl is not null;
select extname,extversion,n.nspname extension_schema from pg_extension e join pg_namespace n on n.oid=e.extnamespace where extname='pg_net';
select count(*) as public_execute_grants_on_resolution_functions from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl where n.nspname='rcss_resolution' and acl.grantee=0 and acl.privilege_type='EXECUTE';
select private.assert_sprint13_3_capabilities();
select position('private.assert_sprint13_3_capabilities' in pg_get_functiondef('private.assert_closing_regime_capabilities()'::regprocedure))>0 as cumulative_activation_chained;
select private.assert_closing_regime_capabilities();
