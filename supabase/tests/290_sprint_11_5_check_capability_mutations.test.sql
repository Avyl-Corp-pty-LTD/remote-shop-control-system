begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('29000000-0000-4000-8000-000000000001','authenticated','authenticated','check-mutation-owner@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values('29100000-0000-4000-8000-000000000002','CHECK capability mutation fixture');
insert into public.shop_memberships(id,shop_id,user_id,role)
values('29200000-0000-4000-8000-000000000002','29100000-0000-4000-8000-000000000002','29000000-0000-4000-8000-000000000001','owner');
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select public.enable_closing_regime_activation('check-mutation-v1','29000000-0000-4000-8000-000000000001')$$,'positive control: enablement succeeds before mutations');

create function pg_temp.rejects_both_activation_paths() returns boolean
language plpgsql security definer set search_path = '' as $function$
declare message text;
begin
  begin
    perform public.enable_closing_regime_activation('check-mutation-v1','29000000-0000-4000-8000-000000000001');
    return false;
  exception when others then
    get stacked diagnostics message=message_text;
    if message<>'closing_regime_capabilities_incomplete' then raise; end if;
  end;
  begin
    perform public.activate_stock_count_regime('29100000-0000-4000-8000-000000000002','29000000-0000-4000-8000-000000000001');
    return false;
  exception when others then
    get stacked diagnostics message=message_text;
    if message<>'closing_regime_capabilities_incomplete' then raise; end if;
  end;
  return true;
end;
$function$;

create function pg_temp.remove_required_check(target_table text,target_constraint text) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare relation regclass; expression_text text; names text[]:='{}'; definitions text[]:='{}'; idx integer; shadow record;
begin
  relation:=target_table::regclass;
  select pg_catalog.pg_get_expr(c.conbin,c.conrelid) into expression_text from pg_catalog.pg_constraint c
    where c.conrelid=relation and c.conname=target_constraint and c.contype='c' and c.convalidated;
  if expression_text is null then raise exception 'missing_test_constraint:%',target_constraint; end if;
  for shadow in select c.conname,pg_catalog.pg_get_constraintdef(c.oid) definition from pg_catalog.pg_constraint c
    where c.conrelid=relation and c.contype='c' and c.convalidated and pg_catalog.pg_get_expr(c.conbin,c.conrelid)=expression_text loop
    names:=array_append(names,shadow.conname); definitions:=array_append(definitions,shadow.definition);
    execute format('alter table %s drop constraint %I',relation,shadow.conname);
  end loop;
  begin
    if not pg_temp.rejects_both_activation_paths() then raise exception 'activation_preflight_did_not_refuse:%',target_constraint; end if;
  exception when others then
    for idx in 1..cardinality(names) loop execute format('alter table %s add constraint %I %s',relation,names[idx],definitions[idx]); end loop;
    raise;
  end;
  for idx in 1..cardinality(names) loop execute format('alter table %s add constraint %I %s',relation,names[idx],definitions[idx]); end loop;
  return true;
end;
$function$;

select ok(pg_temp.remove_required_check('public.cash_counts','cash_counts_ck1'),'CK1 removal stops enablement and shop activation');
select ok(pg_temp.remove_required_check('public.cash_counts','cash_counts_ck2'),'CK2 removal stops enablement and shop activation');
select ok(pg_temp.remove_required_check('public.cash_counts','cash_counts_ck3'),'CK3 removal stops enablement and shop activation');
select ok(pg_temp.remove_required_check('public.cash_counts','cash_counts_ck4'),'CK4 removal stops enablement and shop activation');
select ok(pg_temp.remove_required_check('public.cash_counts','cash_counts_ck5'),'CK5 removal stops enablement and shop activation');
select ok(pg_temp.remove_required_check('public.cash_counts','cash_counts_ck6'),'CK6 removal stops enablement and shop activation');
select ok(pg_temp.remove_required_check('public.cash_counts','cash_counts_ck7'),'CK7 removal stops enablement and shop activation');
select ok(pg_temp.remove_required_check('public.cash_counts','cash_counts_device_attestation_ck'),'device attestation CHECK removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.stock_counts','stock_counts_ck8'),'CK8 removal stops enablement and shop activation');
select ok(pg_temp.remove_required_check('public.stock_counts','stock_counts_ck9'),'CK9 removal stops enablement and shop activation');
select ok(pg_temp.remove_required_check('public.stock_counts','stock_counts_ck10'),'CK10 removal stops enablement and shop activation');
select ok(pg_temp.remove_required_check('public.shop_session_closes','shop_session_closes_ck11'),'CK11 removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.shop_session_closes','shop_session_closes_ck12'),'CK12 removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.shop_session_closes','shop_session_closes_ck13a'),'CK13 mode removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.shop_session_closes','shop_session_closes_ck13b'),'CK13 cash-status removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.shop_session_closes','shop_session_closes_ck13c'),'CK13 stock-status removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.shop_session_closes','shop_session_closes_ck14'),'CK14 removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.shop_session_closes','shop_session_closes_ck15'),'CK15 removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.shop_session_closes','shop_session_closes_ck16_cash'),'CK16 cash evidence equivalence removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.shop_session_closes','shop_session_closes_ck16_stock'),'CK16 stock evidence equivalence removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.shop_session_closes','shop_session_closes_ck17'),'CK17 removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.shop_session_close_exceptions','shop_session_close_exceptions_ck18'),'CK18 removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.shop_session_close_exceptions','shop_session_close_exceptions_ck19'),'CK19 removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.shop_session_close_exception_items','shop_session_close_exception_items_ck20'),'CK20 removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.closing_regime_activation_gate','closing_regime_activation_gate_ck21'),'CK21 removal stops both activation paths');
select ok(pg_temp.remove_required_check('public.closing_regime_activations','closing_regime_activations_ck22'),'CK22 removal stops both activation paths');

create function pg_temp.weakened_check_is_rejected(target_table text,target_constraint text,weak_expression text) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare relation regclass; expression_text text; names text[]:='{}'; definitions text[]:='{}'; idx integer; shadow record;
begin
  relation:=target_table::regclass;
  select pg_catalog.pg_get_expr(c.conbin,c.conrelid) into expression_text from pg_catalog.pg_constraint c
    where c.conrelid=relation and c.conname=target_constraint and c.contype='c' and c.convalidated;
  if expression_text is null then raise exception 'missing_test_constraint:%',target_constraint; end if;
  for shadow in select c.conname,pg_catalog.pg_get_constraintdef(c.oid) definition from pg_catalog.pg_constraint c
    where c.conrelid=relation and c.contype='c' and c.convalidated and pg_catalog.pg_get_expr(c.conbin,c.conrelid)=expression_text loop
    names:=array_append(names,shadow.conname); definitions:=array_append(definitions,shadow.definition);
    execute format('alter table %s drop constraint %I',relation,shadow.conname);
  end loop;
  execute format('alter table %s add constraint %I check (%s)',relation,target_constraint,weak_expression);
  begin
    if not pg_temp.rejects_both_activation_paths() then raise exception 'weak_check_passed_preflight:%',target_constraint; end if;
  exception when others then
    execute format('alter table %s drop constraint %I',relation,target_constraint);
    for idx in 1..cardinality(names) loop execute format('alter table %s add constraint %I %s',relation,names[idx],definitions[idx]); end loop;
    raise;
  end;
  execute format('alter table %s drop constraint %I',relation,target_constraint);
  for idx in 1..cardinality(names) loop execute format('alter table %s add constraint %I %s',relation,names[idx],definitions[idx]); end loop;
  return true;
end;
$function$;

select ok(pg_temp.weakened_check_is_rejected('public.cash_counts','cash_counts_ck1','closing_state = ''closing'' OR true'),'OR true mutant is rejected by both activation paths');
select ok(pg_temp.weakened_check_is_rejected('public.cash_counts','cash_counts_ck1','closing_state IN (''active'',''closing'')'),'broader state set mutant is rejected');
select ok(pg_temp.weakened_check_is_rejected('public.cash_counts','cash_counts_ck1','closing_state IS NOT NULL'),'IS NOT NULL mutant is rejected');
select ok(pg_temp.weakened_check_is_rejected('public.cash_counts','cash_counts_ck1','closing_state <> ''closed'''),'not-equal state mutant is rejected');
select ok(pg_temp.weakened_check_is_rejected('public.cash_counts','cash_counts_ck4','count_regime = 1 OR (blind_context_id IS NOT NULL AND visibility_generation IS NOT NULL AND supersedes_count_id IS NULL AND actor_role IS NOT DISTINCT FROM ''worker''::public.shop_role) OR count_regime = 2'),'missing regime conjunction mutant is rejected');
select ok(pg_temp.weakened_check_is_rejected('public.cash_counts','cash_counts_ck4','count_regime = 1 OR (blind_context_id IS NOT NULL AND visibility_generation IS NOT NULL AND supersedes_count_id IS NULL AND actor_role IS NOT DISTINCT FROM ''worker''::public.shop_role) OR count_regime = 2'),'widened regime branch mutant is rejected');
select ok(pg_temp.weakened_check_is_rejected('public.shop_session_closes','shop_session_closes_ck14','(mode <> ''normal'' OR (cash_status = ''satisfied'' AND stock_status IN (''satisfied'',''grandfathered_exempt''))) OR mode = ''exception'''),'required close predicate embedded in weaker logic is rejected');

select * from finish();
rollback;
