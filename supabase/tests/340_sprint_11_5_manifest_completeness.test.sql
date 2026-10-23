begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('34000000-0000-4000-8000-000000000001','authenticated','authenticated','manifest-owner@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values('34100000-0000-4000-8000-000000000001','Manifest completeness fixture');
insert into public.shop_memberships(id,shop_id,user_id,role)
values('34200000-0000-4000-8000-000000000001','34100000-0000-4000-8000-000000000001','34000000-0000-4000-8000-000000000001','owner');
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select public.enable_closing_regime_activation('manifest-completeness-v1','34000000-0000-4000-8000-000000000001')$$,
 'positive control: complete frozen nullability manifest passes');

create function pg_temp.missing_manifest_entry_refuses_both_paths() returns boolean
language plpgsql security definer set search_path = '' as $function$
declare source text; old_entry text:='(''cash_counts'',''count_regime'',''CK3''),'; changed text;
  detail text; enable_refused boolean:=false; activation_refused boolean:=false;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_required_check_semantics_sprint12()'::regprocedure);
  if pg_catalog.strpos(source,old_entry)=0 then raise exception 'test_manifest_entry_not_found'; end if;
  changed:=pg_catalog.replace(source,old_entry,'');
  execute changed;
  begin
    perform public.enable_closing_regime_activation('manifest-completeness-v1','34000000-0000-4000-8000-000000000001');
  exception when others then
    get stacked diagnostics detail=pg_exception_detail;
    if detail<>'check_manifest_incomplete:CK3' then raise; end if;
    enable_refused:=true;
  end;
  begin
    perform public.activate_stock_count_regime('34100000-0000-4000-8000-000000000001','34000000-0000-4000-8000-000000000001');
  exception when others then
    get stacked diagnostics detail=pg_exception_detail;
    if detail<>'check_manifest_incomplete:CK3' then raise; end if;
    activation_refused:=true;
  end;
  return enable_refused and activation_refused;
end;
$function$;

select ok(pg_temp.missing_manifest_entry_refuses_both_paths(),'an unclassified CHECK dependency makes enablement and per-shop activation refuse');

select * from finish();
rollback;
