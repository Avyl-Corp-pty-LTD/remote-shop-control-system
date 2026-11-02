select current_database() database,current_setting('server_version') pg_version,
 (select system_identifier from pg_control_system()) system_identifier,
 (select count(*) from supabase_migrations.schema_migrations) migration_count,
 (select max(version) from supabase_migrations.schema_migrations) latest_migration,
 (select count(*) from public.expenses) expense_rows;
select encode(extensions.digest(pg_catalog.pg_get_functiondef('private.operation_execution_policy(text,integer)'::regprocedure),'sha256'),'hex') operation_policy_sha256,
 rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid) writer_membership_shape;
