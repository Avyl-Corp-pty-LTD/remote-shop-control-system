begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('32000000-0000-4000-8000-000000000001','authenticated','authenticated','trigger-mutation-owner@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values('32100000-0000-4000-8000-000000000002','Trigger capability mutation fixture');
insert into public.shop_memberships(id,shop_id,user_id,role)
values('32200000-0000-4000-8000-000000000002','32100000-0000-4000-8000-000000000002','32000000-0000-4000-8000-000000000001','owner');
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select public.enable_closing_regime_activation('trigger-mutation-v1','32000000-0000-4000-8000-000000000001')$$,'positive control: full trigger capability enables deployment');

create function pg_temp.remove_trigger_and_assert(target_table text,target_trigger text) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare relation regclass; message text; enable_refused boolean:=false; activation_refused boolean:=false;
begin
  relation:=target_table::regclass;
  execute format('alter table %s disable trigger %I',relation,target_trigger);
  begin
    begin perform public.enable_closing_regime_activation('trigger-mutation-v1','32000000-0000-4000-8000-000000000001');
    exception when others then get stacked diagnostics message=message_text;
      if message<>'closing_regime_capabilities_incomplete' then raise; end if;
      enable_refused:=true;
    end;
    begin perform public.activate_stock_count_regime('32100000-0000-4000-8000-000000000002','32000000-0000-4000-8000-000000000001');
    exception when others then get stacked diagnostics message=message_text;
      if message<>'closing_regime_capabilities_incomplete' then raise; end if;
      activation_refused:=true;
    end;
  exception when others then
    execute format('alter table %s enable trigger %I',relation,target_trigger);
    raise;
  end;
  execute format('alter table %s enable trigger %I',relation,target_trigger);
  return enable_refused and activation_refused;
end;
$function$;

select ok(pg_temp.remove_trigger_and_assert('public.cash_counts','cash_counts_guard'),'one-count and immutable cash-count authority is a STOP 4/5 capability');
select ok(pg_temp.remove_trigger_and_assert('public.cash_counts','cash_counts_no_truncate'),'cash-count no-TRUNCATE protection is an activation capability');
select ok(pg_temp.remove_trigger_and_assert('public.cash_movements','cash_movements_zz_custody_open'),'database custody freeze trigger is an activation capability');
select ok(pg_temp.remove_trigger_and_assert('public.expenses','expenses_zz_custody_open'),'expense custody freeze trigger is an activation capability');
select ok(pg_temp.remove_trigger_and_assert('public.bank_deposits','deposits_zz_custody_open'),'deposit custody freeze trigger is an activation capability');
select ok(pg_temp.remove_trigger_and_assert('public.shop_session_closes','close_integrity_from_close'),'deferred close integrity is an activation capability');
select ok(pg_temp.remove_trigger_and_assert('public.shop_session_close_exceptions','close_integrity_from_exception'),'deferred exception integrity is an activation capability');
select ok(pg_temp.remove_trigger_and_assert('public.shop_session_close_exception_items','close_integrity_from_item'),'deferred exact item-set integrity is an activation capability');
select ok(pg_temp.remove_trigger_and_assert('public.shop_session_state_history','shop_session_history_guard'),'attempt history immutability is an activation capability');
select ok(pg_temp.remove_trigger_and_assert('public.stock_count_regime_activations','stock_activation_choke'),'old activation choke is an activation capability');
select ok(pg_temp.remove_trigger_and_assert('public.closing_regime_activations','closing_activation_choke'),'new activation monotonicity choke is an activation capability');

create function pg_temp.absent_trigger_and_assert() returns boolean
language plpgsql security definer set search_path = '' as $function$
declare message text; enable_refused boolean:=false; activation_refused boolean:=false;
begin
  execute 'drop trigger cash_movements_zz_custody_open on public.cash_movements';
  begin
    begin perform public.enable_closing_regime_activation('trigger-mutation-v1','32000000-0000-4000-8000-000000000001');
    exception when others then get stacked diagnostics message=message_text;
      if message not like 'closing_regime_capabilities_incomplete%' then raise; end if;
      enable_refused:=true;
    end;
    begin perform public.activate_stock_count_regime('32100000-0000-4000-8000-000000000002','32000000-0000-4000-8000-000000000001');
    exception when others then get stacked diagnostics message=message_text;
      if message not like 'closing_regime_capabilities_incomplete%' then raise; end if;
      activation_refused:=true;
    end;
  exception when others then
    execute 'create trigger cash_movements_zz_custody_open before insert on public.cash_movements for each row execute function private.assert_custody_open()';
    raise;
  end;
  execute 'create trigger cash_movements_zz_custody_open before insert on public.cash_movements for each row execute function private.assert_custody_open()';
  return enable_refused and activation_refused;
end;
$function$;

select ok(pg_temp.absent_trigger_and_assert(),'absent custody trigger fails both activation entry points');

create function pg_temp.replace_custody_trigger_and_assert(trigger_sql text) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare message text; enable_refused boolean:=false; activation_refused boolean:=false;
begin
  execute 'drop trigger cash_movements_zz_custody_open on public.cash_movements';
  execute trigger_sql;
  begin
    begin perform public.enable_closing_regime_activation('trigger-mutation-v1','32000000-0000-4000-8000-000000000001');
    exception when others then get stacked diagnostics message=message_text;
      if message not like 'closing_regime_capabilities_incomplete%' then raise; end if;
      enable_refused:=true;
    end;
    begin perform public.activate_stock_count_regime('32100000-0000-4000-8000-000000000002','32000000-0000-4000-8000-000000000001');
    exception when others then get stacked diagnostics message=message_text;
      if message not like 'closing_regime_capabilities_incomplete%' then raise; end if;
      activation_refused:=true;
    end;
  exception when others then
    execute 'drop trigger if exists cash_movements_zz_custody_open on public.cash_movements';
    execute 'create trigger cash_movements_zz_custody_open before insert on public.cash_movements for each row execute function private.assert_custody_open()';
    raise;
  end;
  execute 'drop trigger if exists cash_movements_zz_custody_open on public.cash_movements';
  execute 'create trigger cash_movements_zz_custody_open before insert on public.cash_movements for each row execute function private.assert_custody_open()';
  return enable_refused and activation_refused;
end;
$function$;

select ok(pg_temp.replace_custody_trigger_and_assert($sql$create trigger cash_movements_zz_custody_open before insert on public.cash_movements for each row execute function private.guard_cash_fact_insert()$sql$),
  'same-name custody trigger with a different function fails both activation entry points');
select ok(pg_temp.replace_custody_trigger_and_assert($sql$create trigger cash_movements_zz_custody_open before update on public.cash_movements for each row execute function private.assert_custody_open()$sql$),
  'same-name custody trigger with a different event fails both activation entry points');
select ok(pg_temp.replace_custody_trigger_and_assert($sql$create trigger cash_movements_zz_custody_open after insert on public.cash_movements for each row execute function private.assert_custody_open()$sql$),
  'same-name custody trigger with a different timing fails both activation entry points');

select * from finish();
rollback;
