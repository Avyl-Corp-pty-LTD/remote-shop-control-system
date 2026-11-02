select p.oid::regprocedure signature,r.rolname owner,p.prosecdef,p.proconfig,p.proacl,
 has_function_privilege('anon',p.oid,'EXECUTE') anon_execute,
 has_function_privilege('authenticated',p.oid,'EXECUTE') authenticated_execute,
 has_function_privilege('service_role',p.oid,'EXECUTE') service_role_execute
from pg_catalog.pg_proc p join pg_catalog.pg_roles r on r.oid=p.proowner
where p.oid in ('public.owner_record_off_session_expense_v1(jsonb)'::regprocedure,
 'public.owner_expense_register_v2(uuid,date,date,text,text,integer,jsonb)'::regprocedure,
 'public.owner_report_cash_v3(uuid,text,date)'::regprocedure);
