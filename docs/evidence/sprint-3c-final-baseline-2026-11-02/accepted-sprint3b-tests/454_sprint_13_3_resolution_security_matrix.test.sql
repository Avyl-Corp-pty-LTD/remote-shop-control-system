begin;
select no_plan();

select ok(not has_function_privilege('anon','public.resolution_verify(jsonb)','EXECUTE')
  and has_function_privilege('authenticated','public.resolution_verify(jsonb)','EXECUTE')
  and has_function_privilege('authenticated','public.resolution_acknowledge(jsonb)','EXECUTE')
  and has_function_privilege('authenticated','public.resolution_withdraw(jsonb)','EXECUTE')
  and has_function_privilege('authenticated','public.recovery_claim_submit(jsonb)','EXECUTE'),
  'only authenticated callers can reach the four public command entry points');
select ok(not has_schema_privilege('authenticated','rcss_resolution','USAGE')
  and not has_function_privilege('authenticated','rcss_resolution.resolution_begin(jsonb,text)','EXECUTE')
  and not has_function_privilege('authenticated','rcss_resolution.resolution_append(jsonb,jsonb,uuid[])','EXECUTE'),
  'clients cannot reach trusted bridges or the writer-owned append function');
select ok((select bool_and(prosecdef and proconfig=array['search_path=""']::text[])
  from pg_proc where oid in (
    'public.resolution_verify(jsonb)'::regprocedure,
    'public.resolution_acknowledge(jsonb)'::regprocedure,
    'public.resolution_withdraw(jsonb)'::regprocedure,
    'public.recovery_claim_submit(jsonb)'::regprocedure)),
  'all public command entry points are security definers with pinned empty search paths');
select ok((select bool_and(pg_get_userbyid(proowner)='rcss_resolution_writer')
  from pg_proc where oid in (
    'public.resolution_verify(jsonb)'::regprocedure,
    'public.resolution_acknowledge(jsonb)'::regprocedure,
    'public.resolution_withdraw(jsonb)'::regprocedure,
    'public.recovery_claim_submit(jsonb)'::regprocedure)),
  'all four public commands execute only as the restricted writer');
select ok(not has_function_privilege('rcss_resolution_writer','public.create_sale(jsonb)','EXECUTE')
  and not has_function_privilege('rcss_resolution_writer','private.sale_refund_complete(uuid,uuid,uuid,text)','EXECUTE')
  and not has_function_privilege('rcss_resolution_writer','private.purchase_record_emergency_v2(jsonb)','EXECUTE')
  and not has_function_privilege('rcss_resolution_writer','private.begin_operation(jsonb,text)','EXECUTE'),
  'the writer cannot execute canonical sale, refund, procurement or operation-kernel functions');
select ok(not has_schema_privilege('rcss_resolution_writer','private','USAGE')
  and not has_table_privilege('rcss_resolution_writer','public.sales','SELECT')
  and not has_table_privilege('rcss_resolution_writer','public.cash_movements','INSERT')
  and not has_table_privilege('rcss_resolution_writer','public.inventory_movements','INSERT')
  and not has_table_privilege('rcss_resolution_writer','private.sale_refund_payouts','INSERT'),
  'effective writer privileges deny private helpers and canonical financial or inventory facts');

create function pg_temp.assert_writer_denials() returns boolean language plpgsql as $$
begin
  begin insert into public.sales default values; return false; exception when insufficient_privilege then null; end;
  begin insert into public.cash_movements default values; return false; exception when insufficient_privilege then null; end;
  begin insert into public.inventory_movements default values; return false; exception when insufficient_privilege then null; end;
  begin perform 1 from public.operations; return false; exception when insufficient_privilege then null; end;
  begin perform private.inventory_uuid(null); return false; exception when insufficient_privilege then null; end;
  begin perform public.create_sale(null::jsonb); return false; exception when insufficient_privilege then null; end;
  begin perform private.sale_refund_complete(null::uuid,null::uuid,null::uuid,null::text); return false; exception when insufficient_privilege then null; end;
  begin perform private.purchase_record_emergency_v2(null::jsonb); return false; exception when insufficient_privilege then null; end;
  begin perform private.begin_operation(null::jsonb,null::text); return false; exception when insufficient_privilege then null; end;
  perform set_config('test.writer_denials','passed',true);
  return true;
end $$;
grant execute on function pg_temp.assert_writer_denials() to rcss_resolution_writer;
set local role rcss_resolution_writer;
select pg_temp.assert_writer_denials();
reset role;
drop function pg_temp.assert_writer_denials();
select ok(current_setting('test.writer_denials',true)='passed',
  'SEC-9..11: actual restricted-writer INSERT, SELECT and helper calls all raise insufficient privilege');

select is(rcss_resolution.resolution_boundary_intact(),true,
  'all actual entry-point and reachable graph checks still pass after denied access probes');
select * from finish();
rollback;
