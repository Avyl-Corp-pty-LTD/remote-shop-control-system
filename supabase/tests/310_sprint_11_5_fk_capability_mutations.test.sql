begin;
select no_plan();

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values('31000000-0000-4000-8000-000000000001','authenticated','authenticated','fk-mutation-owner@test.invalid','',now(),'{}','{}');
insert into public.shops(id,name) values('31100000-0000-4000-8000-000000000002','FK capability mutation fixture');
insert into public.shop_memberships(id,shop_id,user_id,role)
values('31200000-0000-4000-8000-000000000002','31100000-0000-4000-8000-000000000002','31000000-0000-4000-8000-000000000001','owner');
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select public.enable_closing_regime_activation('fk-mutation-v1','31000000-0000-4000-8000-000000000001')$$,'positive control: enablement passes with all exact-attempt links');

create function pg_temp.rejects_both_binding_paths() returns boolean
language plpgsql security definer set search_path = '' as $function$
declare message text; enable_refused boolean:=false;
begin
  begin perform public.enable_closing_regime_activation('fk-mutation-v1','31000000-0000-4000-8000-000000000001');
  exception when others then get stacked diagnostics message=message_text;
    if message<>'closing_regime_capabilities_incomplete' then raise; end if;
    enable_refused:=true;
  end;
  if not enable_refused then return false; end if;
  begin perform public.activate_stock_count_regime('31100000-0000-4000-8000-000000000002','31000000-0000-4000-8000-000000000001');
  exception when others then get stacked diagnostics message=message_text;
    if message<>'closing_regime_capabilities_incomplete' then raise; end if;
    return true;
  end;
  return false;
end;
$function$;

create function pg_temp.remove_exact_fk(target_table text,target_constraint text) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare relation regclass; target pg_catalog.pg_constraint; names text[]:='{}'; definitions text[]:='{}'; idx integer; shadow record;
begin
  relation:=target_table::regclass;
  select c.* into target from pg_catalog.pg_constraint c where c.conrelid=relation and c.conname=target_constraint and c.contype='f' and c.convalidated;
  if not found then raise exception 'missing_test_fk:%',target_constraint; end if;
  for shadow in select c.conname,pg_catalog.pg_get_constraintdef(c.oid) definition from pg_catalog.pg_constraint c
    where c.conrelid=target.conrelid and c.confrelid=target.confrelid and c.contype='f' and c.convalidated
      and c.conkey=target.conkey and c.confkey=target.confkey and c.confdeltype=target.confdeltype and c.confupdtype=target.confupdtype loop
    names:=array_append(names,shadow.conname); definitions:=array_append(definitions,shadow.definition);
    execute format('alter table %s drop constraint %I',relation,shadow.conname);
  end loop;
  begin
    if not pg_temp.rejects_both_binding_paths() then raise exception 'fk_preflight_did_not_refuse:%',target_constraint; end if;
  exception when others then
    for idx in 1..cardinality(names) loop execute format('alter table %s add constraint %I %s',relation,names[idx],definitions[idx]); end loop;
    raise;
  end;
  for idx in 1..cardinality(names) loop execute format('alter table %s add constraint %I %s',relation,names[idx],definitions[idx]); end loop;
  return true;
end;
$function$;

select ok(pg_temp.remove_exact_fk('public.cash_counts','cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey'),'C1 cash count to exact closing history removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.cash_counts','cash_counts_shop_id_operation_id_shop_session_id_actor_use_fkey'),'C2 cash count to exact operation actor removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.cash_counts','cash_counts_context_fk'),'C3 cash count to exact blind context removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.stock_counts','stock_counts_closing_history_id_shop_session_id_shop_id_cl_fkey'),'S1 stock header to exact closing history removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.stock_counts','stock_counts_shop_id_operation_id_shop_session_id_actor_us_fkey'),'S2 stock header to exact operation actor removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.stock_counts','stock_counts_shop_session_id_shop_id_fkey'),'S3 stock header to session removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.stock_count_lines','stock_count_lines_shop_id_count_id_fkey'),'S4 stock line to exact header removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.stock_count_scope_exclusions','stock_count_scope_exclusions_shop_id_count_id_fkey'),'S5 stock exclusion to exact header removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.shop_session_closes','shop_session_closes_session_id_shop_id_closing_attempt_seq_fkey'),'X1 close to exact CLOSING history removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.shop_session_closes','shop_session_closes_session_id_shop_id_closed_history_seq__fkey'),'X2 close to exact CLOSED history removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.shop_session_closes','shop_session_closes_shop_id_cash_count_id_session_id_closi_fkey'),'X3 close to exact cash evidence removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.shop_session_closes','shop_session_closes_shop_id_stock_count_id_session_id_clos_fkey'),'X4 close to exact stock evidence removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.shop_session_closes','shop_session_closes_session_id_shop_id_fkey'),'X5 close to session identity removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.shop_session_close_exceptions','shop_session_close_exceptions_shop_id_close_id_fkey'),'X6 exception to close removal stops both paths');
select ok(pg_temp.remove_exact_fk('public.shop_session_close_exception_items','shop_session_close_exception_items_shop_id_close_id_fkey'),'X7 item to exception removal stops both paths');

create function pg_temp.same_name_weaker_cash_fk_refused() returns boolean
language plpgsql security definer set search_path = '' as $function$
declare names text[]:='{}'; definitions text[]:='{}'; shadow record; idx integer; refusal_ok boolean;
begin
  for shadow in select c.conname,pg_catalog.pg_get_constraintdef(c.oid) definition
    from pg_catalog.pg_constraint c
    where c.conrelid='public.cash_counts'::regclass and c.confrelid='public.shop_session_state_history'::regclass
      and c.contype='f' and c.convalidated
      and c.conkey=(select x.conkey from pg_catalog.pg_constraint x where x.conrelid='public.cash_counts'::regclass and x.conname='cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey')
      and c.confkey=(select x.confkey from pg_catalog.pg_constraint x where x.conrelid='public.cash_counts'::regclass and x.conname='cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey')
  loop
    names:=array_append(names,shadow.conname); definitions:=array_append(definitions,shadow.definition);
    execute format('alter table public.cash_counts drop constraint %I',shadow.conname);
  end loop;
  alter table public.cash_counts add constraint cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey
    foreign key(shop_id,shop_session_id) references public.shop_sessions(shop_id,id) on delete restrict;
  refusal_ok:=pg_temp.rejects_both_binding_paths();
  alter table public.cash_counts drop constraint cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey;
  for idx in 1..cardinality(names) loop
    execute format('alter table public.cash_counts add constraint %I %s',names[idx],definitions[idx]);
  end loop;
  return refusal_ok;
exception when others then
  begin alter table public.cash_counts drop constraint cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey; exception when undefined_object then null; end;
  for idx in 1..cardinality(names) loop
    execute format('alter table public.cash_counts add constraint %I %s',names[idx],definitions[idx]);
  end loop;
  raise;
end;
$function$;
select ok(pg_temp.same_name_weaker_cash_fk_refused(),'same-name session-only substitute fails both activation preflights');

create function pg_temp.cash_fk_variant_refused(variant_name text) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare original_definition text; constraint_name text:='cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey'; changed_definition text; refused boolean;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into original_definition
  from pg_catalog.pg_constraint c
  where c.conrelid='public.cash_counts'::regclass and c.conname=constraint_name and c.contype='f' and c.convalidated;
  if original_definition is null then raise exception 'missing_cash_fk_for_variant'; end if;
  if variant_name='not_valid' then
    changed_definition:=original_definition||' NOT VALID';
  elsif variant_name='wrong_delete_action' then
    if position('ON DELETE RESTRICT' in original_definition)=0 then raise exception 'unexpected_fk_delete_action:%',original_definition; end if;
    changed_definition:=replace(original_definition,'ON DELETE RESTRICT','ON DELETE CASCADE');
  else raise exception 'unknown_fk_variant:%',variant_name;
  end if;
  alter table public.cash_counts drop constraint cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey;
  execute format('alter table public.cash_counts add constraint %I %s',constraint_name,changed_definition);
  refused:=pg_temp.rejects_both_binding_paths();
  alter table public.cash_counts drop constraint cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey;
  execute format('alter table public.cash_counts add constraint %I %s',constraint_name,original_definition);
  return refused;
exception when others then
  begin alter table public.cash_counts drop constraint cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey; exception when undefined_object then null; end;
  if original_definition is not null then execute format('alter table public.cash_counts add constraint %I %s',constraint_name,original_definition); end if;
  raise;
end;
$function$;

select ok(pg_temp.cash_fk_variant_refused('not_valid'),'NOT VALID exact-attempt FK is rejected by both activation preflights');
select ok(pg_temp.cash_fk_variant_refused('wrong_delete_action'),'wrong referential action is rejected by both activation preflights');

create function pg_temp.cash_fk_column_order_refused(variant_name text) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare original_definition text; constraint_name text:='cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey'; changed_definition text; refused boolean;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into original_definition from pg_catalog.pg_constraint c
  where c.conrelid='public.cash_counts'::regclass and c.conname=constraint_name and c.contype='f' and c.convalidated;
  if original_definition is null then raise exception 'missing_cash_fk_for_order_variant'; end if;
  if variant_name='cross_paired_source' then
    changed_definition:='FOREIGN KEY(shop_id,shop_session_id,closing_attempt_seq,closing_state) REFERENCES public.shop_session_state_history(session_id,shop_id,seq,to_state) ON DELETE RESTRICT';
  elsif variant_name='wrong_parent_order' then
    alter table public.shop_session_state_history add constraint f15_wrong_order_parent_unique unique(shop_id,session_id,seq,to_state);
    changed_definition:='FOREIGN KEY(shop_session_id,shop_id,closing_attempt_seq,closing_state) REFERENCES public.shop_session_state_history(shop_id,session_id,seq,to_state) ON DELETE RESTRICT';
  else raise exception 'unknown_cash_fk_order_variant:%',variant_name;
  end if;
  alter table public.cash_counts drop constraint cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey;
  execute format('alter table public.cash_counts add constraint %I %s',constraint_name,changed_definition);
  refused:=pg_temp.rejects_both_binding_paths();
  alter table public.cash_counts drop constraint cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey;
  execute format('alter table public.cash_counts add constraint %I %s',constraint_name,original_definition);
  if variant_name='wrong_parent_order' then alter table public.shop_session_state_history drop constraint f15_wrong_order_parent_unique; end if;
  return refused;
exception when others then
  begin alter table public.cash_counts drop constraint cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey; exception when undefined_object then null; end;
  if original_definition is not null then execute format('alter table public.cash_counts add constraint %I %s',constraint_name,original_definition); end if;
  if variant_name='wrong_parent_order' then begin alter table public.shop_session_state_history drop constraint f15_wrong_order_parent_unique; exception when undefined_object then null; end; end if;
  raise;
end;
$function$;

select ok(pg_temp.cash_fk_column_order_refused('cross_paired_source'),'cross-paired source columns fail both activation preflights');
select ok(pg_temp.cash_fk_column_order_refused('wrong_parent_order'),'wrong ordered target columns fail both activation preflights');

select * from finish();
rollback;
