begin;
select no_plan();
select set_config('test.sprint13_0b_reductions_before',(select count(*)::text from private.credit_obligation_reductions),true);
select set_config('test.sprint13_0b_inventory_before',(select count(*)::text from public.inventory_movements where movement_type::text in ('correction_restore','correction_replace','return_restock')),true);

select has_table('public','sale_amendments','canonical sale amendment event table exists');
select has_table('public','sale_amendment_lines','immutable line effects exist');
select has_table('public','sale_amendment_tenders','immutable tender effects exist');
select ok((select relrowsecurity from pg_class where oid='public.sale_amendments'::regclass),'amendment header RLS is enabled');
select ok((select relrowsecurity from pg_class where oid='public.sale_amendment_lines'::regclass),'amendment line RLS is enabled');
select ok((select relrowsecurity from pg_class where oid='public.sale_amendment_tenders'::regclass),'amendment tender RLS is enabled');
select ok(not has_table_privilege('authenticated','public.sale_amendments','insert') and not has_table_privilege('service_role','public.sale_amendments','insert'),'clients and service role cannot directly insert amendment headers');
select ok(not has_table_privilege('authenticated','public.sale_amendment_lines','insert') and not has_table_privilege('service_role','public.sale_amendment_lines','insert'),'clients and service role cannot directly insert amendment lines');
select ok(not has_table_privilege('authenticated','public.sale_amendment_tenders','insert') and not has_table_privilege('service_role','public.sale_amendment_tenders','insert'),'clients and service role cannot directly insert amendment tenders');
select ok(not has_table_privilege('authenticated','public.sale_amendments','update') and not has_table_privilege('service_role','public.sale_amendments','delete'),'amendment header mutation privileges are revoked');
select ok(exists(select 1 from pg_constraint where conrelid='public.sale_amendments'::regclass and conname='sale_amendments_original_sale_fkey'),'header binds exact original shop/sale/operation/session/actor');
select ok(exists(select 1 from pg_constraint where conrelid='public.sale_amendments'::regclass and conname='sale_amendments_operation_fkey'),'header binds exact event operation/session/actor/role');
select ok(exists(select 1 from pg_constraint where conrelid='public.sale_amendments'::regclass and contype='u' and conname='sale_amendments_shop_id_sale_id_seq_key'),'per-sale revision is unique');
select ok(exists(select 1 from pg_trigger where tgrelid='public.sale_amendments'::regclass and tgname='sale_amendments_guard' and tgenabled<>'D'),'header append-only guard is enabled');
select ok(exists(select 1 from pg_trigger where tgrelid='public.sale_amendment_lines'::regclass and tgname='sale_amendment_lines_guard' and tgenabled<>'D'),'line append-only guard is enabled');
select ok(exists(select 1 from pg_trigger where tgrelid='public.sale_amendment_tenders'::regclass and tgname='sale_amendment_tenders_guard' and tgenabled<>'D'),'tender append-only guard is enabled');
select ok(exists(select 1 from pg_trigger where tgname='sale_amendment_header_integrity' and tgdeferrable and tginitdeferred),'event conservation check is deferred to commit');
select ok(not has_function_privilege('service_role','private.effective_sale_tenders(uuid,uuid)','execute') and not has_function_privilege('authenticated','private.effective_sale_tenders(uuid,uuid)','execute'),'effective tender helper is private to trusted SECURITY DEFINER consumers');
select is(private.sale_amendment_revision('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002'),0::bigint,'a sale with no amendment has revision zero');
select is((select count(*)::integer from private.effective_sale_tenders('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002')),0,'effective tender helper returns no rows for an unrelated nonexistent sale');
select ok(exists(select 1 from public.operation_types where code='sale.correct'),
  '13.0C correction operation remains registered after later additive refund migrations');
select ok(not exists(select 1 from pg_class where relname in ('cash_refund','cash_correction'))
  and to_regclass('private.credit_obligation_reductions') is not null
  and (select count(*)::text from private.credit_obligation_reductions)=current_setting('test.sprint13_0b_reductions_before'),
  'later additive migrations preserve the legacy refund boundary and this suite posts no credit reductions');
select is((select count(*)::text from public.inventory_movements where movement_type::text in ('correction_restore','correction_replace','return_restock')),
  current_setting('test.sprint13_0b_inventory_before'),'this amendment foundation suite posts no correction or return inventory movement');
select lives_ok($$select private.assert_closing_regime_capabilities()$$,'Sprint 11.5 plus 13.0A and 13.0B capabilities remain complete');
select ok(not has_table_privilege('anon','public.sale_amendments','select') and not has_table_privilege('anon','public.sale_amendment_lines','select') and not has_table_privilege('anon','public.sale_amendment_tenders','select'),'anonymous role has no amendment ledger read privilege');
select ok(not has_table_privilege('authenticated','public.sale_amendments','update') and not has_table_privilege('authenticated','public.sale_amendment_lines','update') and not has_table_privilege('authenticated','public.sale_amendment_tenders','update')
  and not has_table_privilege('authenticated','public.sale_amendments','delete') and not has_table_privilege('authenticated','public.sale_amendment_lines','delete') and not has_table_privilege('authenticated','public.sale_amendment_tenders','delete')
  and not has_table_privilege('authenticated','public.sale_amendments','truncate') and not has_table_privilege('authenticated','public.sale_amendment_lines','truncate') and not has_table_privilege('authenticated','public.sale_amendment_tenders','truncate'),'authenticated cannot mutate amendment tables by UPDATE, DELETE, or TRUNCATE privilege');

-- Exercise the REST-facing roles, not only ACL catalog inspection. These rows
-- are intentionally invalid; table privilege denial must happen first.
set local role authenticated;
select set_config('request.jwt.claim.sub','61000000-0000-4000-8000-000000000001',true);
select throws_ok($$insert into public.sale_amendments(id,shop_id,sale_id,original_sale_operation_id,original_sale_session_id,original_sale_actor_user_id,operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,seq)
 values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'61000000-0000-4000-8000-000000000001','owner','correction',1)$$,'42501',null,'authenticated Owner cannot directly INSERT an amendment header');
select throws_ok($$insert into public.sale_amendment_lines(id,shop_id,amendment_id,sale_id,line_number,line_role,original_sale_line_id,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,'replacement',null,gen_random_uuid(),'x','physical','each','fixed',1,1,1,gen_random_uuid())$$,'42501',null,'authenticated Owner cannot directly INSERT amendment lines');
select throws_ok($$insert into public.sale_amendment_tenders(id,shop_id,amendment_id,sale_id,tender_type,effect_type,amount_cents,direction,custody_state)
 values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'cash','reversal',1,-1,'till')$$,'42501',null,'authenticated Owner cannot directly INSERT amendment tenders');
select throws_ok($$update public.sale_amendments set seq=seq where false$$,'42501',null,'authenticated Owner cannot UPDATE amendment headers');
select throws_ok($$delete from public.sale_amendment_lines where false$$,'42501',null,'authenticated Owner cannot DELETE amendment lines');
select throws_ok($$truncate public.sale_amendment_tenders$$,'42501',null,'authenticated Owner cannot TRUNCATE amendment tenders');
select set_config('request.jwt.claim.sub','61000000-0000-4000-8000-000000000002',true);
select throws_ok($$insert into public.sale_amendments(id,shop_id,sale_id,original_sale_operation_id,original_sale_session_id,original_sale_actor_user_id,operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,seq)
 values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'61000000-0000-4000-8000-000000000002','worker','correction',1)$$,'42501',null,'authenticated Worker cannot directly INSERT an amendment header');
select throws_ok($$insert into public.sale_amendment_lines(id,shop_id,amendment_id,sale_id,line_number,line_role,original_sale_line_id,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,'replacement',null,gen_random_uuid(),'x','physical','each','fixed',1,1,1,gen_random_uuid())$$,'42501',null,'authenticated Worker cannot directly INSERT amendment lines');
select throws_ok($$insert into public.sale_amendment_tenders(id,shop_id,amendment_id,sale_id,tender_type,effect_type,amount_cents,direction,custody_state)
 values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'cash','reversal',1,-1,'till')$$,'42501',null,'authenticated Worker cannot directly INSERT amendment tenders');
reset role;
set local role anon;
select throws_ok($$insert into public.sale_amendments(id,shop_id,sale_id,original_sale_operation_id,original_sale_session_id,original_sale_actor_user_id,operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,seq)
 values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'61000000-0000-4000-8000-000000000001','owner','correction',1)$$,'42501',null,'anonymous cannot directly INSERT an amendment header');
select throws_ok($$insert into public.sale_amendment_lines(id,shop_id,amendment_id,sale_id,line_number,line_role,original_sale_line_id,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
 values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,'replacement',null,gen_random_uuid(),'x','physical','each','fixed',1,1,1,gen_random_uuid())$$,'42501',null,'anonymous cannot directly INSERT amendment lines');
select throws_ok($$insert into public.sale_amendment_tenders(id,shop_id,amendment_id,sale_id,tender_type,effect_type,amount_cents,direction,custody_state)
 values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'cash','reversal',1,-1,'till')$$,'42501',null,'anonymous cannot directly INSERT amendment tenders');
reset role;

grant insert on public.sale_amendments to authenticated;
select throws_ok($$select private.assert_closing_regime_capabilities()$$,'P0001','closing_regime_capabilities_incomplete','M4: granting authenticated direct INSERT fails the live capability manifest');
revoke insert on public.sale_amendments from authenticated;
grant insert on public.sale_amendment_lines to authenticated;
select throws_ok($$select private.assert_closing_regime_capabilities()$$,'P0001','closing_regime_capabilities_incomplete','granting direct line INSERT also fails the live capability manifest');
revoke insert on public.sale_amendment_lines from authenticated;
grant insert on public.sale_amendment_tenders to authenticated;
select throws_ok($$select private.assert_closing_regime_capabilities()$$,'P0001','closing_regime_capabilities_incomplete','granting direct tender INSERT also fails the live capability manifest');
revoke insert on public.sale_amendment_tenders from authenticated;
select lives_ok($$select private.assert_closing_regime_capabilities()$$,'M4: restoring the INSERT revocation restores capability activation');

create function pg_temp.replace_function_refuses_activation(target_function regprocedure,replacement text,expected_detail text)
returns boolean language plpgsql security definer set search_path = '' as $function$
declare source text; detail text; refused boolean:=false;
begin
  source:=pg_catalog.pg_get_functiondef(target_function);
  execute replacement;
  begin perform private.assert_closing_regime_capabilities();
  exception when others then get stacked diagnostics detail=pg_exception_detail;
    if pg_catalog.left(detail,length(expected_detail))<>expected_detail then raise; end if; refused:=true;
  end;
  execute source;
  return refused;
end;
$function$;
revoke all on function pg_temp.replace_function_refuses_activation(regprocedure,text,text) from public;

select ok(pg_temp.replace_function_refuses_activation(
  'private.guard_sale_amendment_write()'::regprocedure,
  $mutation$create or replace function private.guard_sale_amendment_write() returns trigger language plpgsql security definer set search_path = '' as $body$ begin return new; end $body$$mutation$,
  'amendment_header_guard_semantics_invalid'),'M9: a no-op critical amendment guard fails activation fingerprint verification');
select ok(pg_temp.replace_function_refuses_activation(
  'private.guard_sale_amendment_child_write()'::regprocedure,
  $mutation$create or replace function private.guard_sale_amendment_child_write() returns trigger language plpgsql security definer set search_path = '' as $body$ begin return new; end $body$$mutation$,
  'amendment_child_guard_semantics_invalid'),'M-C2/C3: replacing the committed-parent child guard with a no-op fails capability activation');
select ok(pg_temp.replace_function_refuses_activation(
  'private.assert_amendment_event(uuid,uuid)'::regprocedure,
  $mutation$create or replace function private.assert_amendment_event(target_shop uuid,target_amendment uuid) returns void language plpgsql security definer set search_path = '' as $body$ begin return; end $body$$mutation$,
  'amendment_assertion_semantics_invalid'),'M8: removing the deferred financial assertion fails activation fingerprint verification');
select ok(pg_temp.replace_function_refuses_activation(
  'private.effective_sale_tenders(uuid,uuid)'::regprocedure,
  $mutation$create or replace function private.effective_sale_tenders(target_shop uuid,target_sale uuid) returns table(tender_type text,amount_cents bigint) language sql stable security definer set search_path = '' as $body$ select null::text,null::bigint where false $body$$mutation$,
  'effective_tender_semantics_invalid'),'M6: ignoring amendment tender effects fails activation fingerprint verification');
create function pg_temp.removing_revision_unique_refuses_activation() returns boolean
language plpgsql security definer set search_path = '' as $function$
declare detail text; refused boolean:=false;
begin
  alter table public.sale_amendments drop constraint sale_amendments_shop_id_sale_id_seq_key;
  begin perform private.assert_closing_regime_capabilities();
  exception when others then get stacked diagnostics detail=pg_exception_detail;
    if position('amendment_ledger_binding_invalid' in detail)<>1 then raise; end if; refused:=true;
  end;
  alter table public.sale_amendments add constraint sale_amendments_shop_id_sale_id_seq_key unique(shop_id,sale_id,seq);
  return refused;
end;
$function$;
revoke all on function pg_temp.removing_revision_unique_refuses_activation() from public;
select ok(pg_temp.removing_revision_unique_refuses_activation(),'M1: removing per-sale revision uniqueness fails the amendment manifest');
create function pg_temp.removing_sale_binding_refuses_activation() returns boolean
language plpgsql security definer set search_path = '' as $function$
declare detail text; refused boolean:=false;
begin
  alter table public.sale_amendments drop constraint sale_amendments_original_sale_fkey;
  begin perform private.assert_closing_regime_capabilities();
  exception when others then get stacked diagnostics detail=pg_exception_detail;
    if position('amendment_ledger_binding_invalid' in detail)<>1 then raise; end if; refused:=true;
  end;
  alter table public.sale_amendments add constraint sale_amendments_original_sale_fkey
    foreign key(shop_id,sale_id,original_sale_operation_id,original_sale_session_id,original_sale_actor_user_id)
    references public.sales(shop_id,id,operation_id,shop_session_id,actor_user_id) on delete restrict;
  return refused;
end;
$function$;
revoke all on function pg_temp.removing_sale_binding_refuses_activation() from public;
select ok(pg_temp.removing_sale_binding_refuses_activation(),'M5: removing the composite original-sale binding fails the amendment manifest');
create function pg_temp.weakening_amendment_check_refuses_activation(target_table regclass,target_name text,replacement_check text,failure_code text)
returns boolean language plpgsql security definer set search_path = '' as $function$
declare definition text; detail text; refused boolean:=false;
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into definition from pg_catalog.pg_constraint c
    where c.conrelid=target_table and c.conname=target_name;
  execute pg_catalog.format('alter table %s drop constraint %I',target_table,target_name);
  execute pg_catalog.format('alter table %s add constraint %I check (%s)',target_table,target_name,replacement_check);
  begin perform private.assert_closing_regime_capabilities();
  exception when others then get stacked diagnostics detail=pg_exception_detail;
    if pg_catalog.left(detail,length(failure_code))<>failure_code then raise; end if; refused:=true;
  end;
  execute pg_catalog.format('alter table %s drop constraint %I',target_table,target_name);
  execute pg_catalog.format('alter table %s add constraint %I %s',target_table,target_name,definition);
  return refused;
end;
$function$;
revoke all on function pg_temp.weakening_amendment_check_refuses_activation(regclass,text,text,text) from public;
select ok(pg_temp.weakening_amendment_check_refuses_activation('public.sale_amendments'::regclass,'sale_amendments_amendment_kind_check','amendment_kind IN (''correction'',''refund'') OR true','amendment_kind_domain_invalid'),'M1: OR-weakened amendment-kind CHECK fails capability verification');
select ok(pg_temp.weakening_amendment_check_refuses_activation('public.sale_amendments'::regclass,'sale_amendments_seq_check','seq > 0 OR seq = -5','amendment_seq_domain_invalid'),'M2: OR-weakened positive-sequence CHECK fails capability verification');
select ok(pg_temp.weakening_amendment_check_refuses_activation('public.sale_amendment_lines'::regclass,'sale_amendment_lines_line_role_check','line_role IN (''reversed'',''replacement'') OR true','amendment_line_role_domain_invalid'),'M3: OR-weakened line-role CHECK fails capability verification');
select ok(pg_temp.weakening_amendment_check_refuses_activation('public.sale_amendments'::regclass,'sale_amendments_amendment_kind_check','amendment_kind IN (''correction'',''refund'',''other'')','amendment_kind_domain_invalid'),'M4: added amendment kind fails capability verification');
select ok(pg_temp.weakening_amendment_check_refuses_activation('public.sale_amendment_lines'::regclass,'sale_amendment_lines_line_role_check','line_role IN (''reversed'',''replacement'',''other'')','amendment_line_role_domain_invalid'),'M5: added line role fails capability verification');
create function pg_temp.disabling_amendment_truncate_refuses_activation(target_table regclass,target_name text)
returns boolean language plpgsql security definer set search_path = '' as $function$
declare detail text; refused boolean:=false;
begin
  execute pg_catalog.format('alter table %s disable trigger %I',target_table,target_name);
  begin perform private.assert_closing_regime_capabilities();
  exception when others then get stacked diagnostics detail=pg_exception_detail;
    if pg_catalog.left(detail,length('amendment_truncate_guard_invalid:'))<>'amendment_truncate_guard_invalid:' then raise; end if; refused:=true;
  end;
  execute pg_catalog.format('alter table %s enable trigger %I',target_table,target_name);
  return refused;
end;
$function$;
revoke all on function pg_temp.disabling_amendment_truncate_refuses_activation(regclass,text) from public;
select ok(pg_temp.disabling_amendment_truncate_refuses_activation('public.sale_amendments'::regclass,'sale_amendments_no_truncate'),'M-D: disabling header truncate guard fails capability verification');
select ok(pg_temp.disabling_amendment_truncate_refuses_activation('public.sale_amendment_lines'::regclass,'sale_amendment_lines_no_truncate'),'M-E: disabling line truncate guard fails capability verification');
select ok(pg_temp.disabling_amendment_truncate_refuses_activation('public.sale_amendment_tenders'::regclass,'sale_amendment_tenders_no_truncate'),'M-F: disabling tender truncate guard fails capability verification');
create function pg_temp.domain_check_rejects(target_table regclass,guard_name text,insert_statement text,expected_constraint text)
returns boolean language plpgsql security definer set search_path = '' as $function$
declare actual_constraint text; rejected boolean:=false;
begin
  execute pg_catalog.format('alter table %s disable trigger %I',target_table,guard_name);
  begin
    execute insert_statement;
  exception when check_violation then
    get stacked diagnostics actual_constraint=constraint_name;
    rejected:=actual_constraint=expected_constraint;
  end;
  execute pg_catalog.format('alter table %s enable trigger %I',target_table,guard_name);
  return rejected;
end;
$function$;
revoke all on function pg_temp.domain_check_rejects(regclass,text,text,text) from public;
select ok(pg_temp.domain_check_rejects('public.sale_amendments'::regclass,'sale_amendments_guard',
  $sql$insert into public.sale_amendments(id,shop_id,sale_id,original_sale_operation_id,original_sale_session_id,original_sale_actor_user_id,operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,seq)
    values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'owner','other',1)$sql$,
  'sale_amendments_amendment_kind_check'),'invalid amendment kind is rejected by the table CHECK');
select ok(pg_temp.domain_check_rejects('public.sale_amendments'::regclass,'sale_amendments_guard',
  $sql$insert into public.sale_amendments(id,shop_id,sale_id,original_sale_operation_id,original_sale_session_id,original_sale_actor_user_id,operation_id,event_session_id,actor_user_id,actor_role,amendment_kind,seq)
    values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'owner','correction',0)$sql$,
  'sale_amendments_seq_check'),'nonpositive sequence is rejected by the table CHECK');
select ok(pg_temp.domain_check_rejects('public.sale_amendment_lines'::regclass,'sale_amendment_lines_guard',
  $sql$insert into public.sale_amendment_lines(id,shop_id,amendment_id,sale_id,line_number,line_role,original_sale_line_id,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents)
    values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,'other',null,gen_random_uuid(),'x','physical','each','fixed',1,1,1)$sql$,
  'sale_amendment_lines_inventory_state_ck'),'invalid amendment line role/state pairing is rejected by the table CHECK');
create function pg_temp.removing_creation_stamp_default_refuses_activation() returns boolean
language plpgsql security definer set search_path = '' as $function$
declare detail text; refused boolean:=false;
begin
  alter table public.sale_amendments alter column creation_xid drop default;
  begin perform private.assert_closing_regime_capabilities();
  exception when others then get stacked diagnostics detail=pg_exception_detail;
    if pg_catalog.left(detail,length('amendment_creation_transaction_stamp_invalid'))<>'amendment_creation_transaction_stamp_invalid' then raise; end if; refused:=true;
  end;
  alter table public.sale_amendments alter column creation_xid set default pg_catalog.pg_current_xact_id();
  return refused;
end;
$function$;
revoke all on function pg_temp.removing_creation_stamp_default_refuses_activation() from public;
select ok(pg_temp.removing_creation_stamp_default_refuses_activation(),'M-G: removing current-transaction stamp default fails capability verification');
select lives_ok($$select private.assert_closing_regime_capabilities()$$,'restoring every constraint and truncate guard restores activation');

select * from finish();
rollback;
