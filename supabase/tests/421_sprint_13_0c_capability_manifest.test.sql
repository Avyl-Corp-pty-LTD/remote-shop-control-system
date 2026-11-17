begin;
select no_plan();

select is(encode(extensions.digest(pg_get_functiondef('private.operation_execution_policy(text,integer)'::regprocedure),'sha256'),'hex'),
  '693ba5e907b1711907ae88264b0af086496be0c676baa2bdd2d94017901da33d','operation type policy is exactly pinned including the approved branches and Sprint 3D correction policy');
select is(encode(extensions.digest(pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure),'sha256'),'hex'),
  '9efdd6b45aaa4ac079b735128711270166f82c00d07cb922da666c17abf265a9','activated cash basis requires proven session order and remains exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('public.correct_sale(jsonb)'::regprocedure),'sha256'),'hex'),
  '1618d8ff748d897ca3d19be8cd71a4aa8469b6bb2a4bb71895b932497b4e523d','STATIC: correction command includes approved Sprint 1C CS001 handling and retains the pending-refund guard');
select ok(pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure) like
  '%''private.operation_execution_policy(text,integer)''::regprocedure,''OPERATION_POLICY'',''693ba5e907b1711907ae88264b0af086496be0c676baa2bdd2d94017901da33d''%'
  and pg_get_functiondef('private.assert_sprint13c_capabilities()'::regprocedure) like
  '%''public.correct_sale(jsonb)''::regprocedure,''CORRECTION_COMMAND'',''1618d8ff748d897ca3d19be8cd71a4aa8469b6bb2a4bb71895b932497b4e523d''%',
  'STATIC: Sprint 13C capability assertion pins the same approved correct_sale fingerprint');
select ok((select prosrc ilike '%current_state in (''authorized'',''executing'',''executed'')%'
    and prosrc ilike '%current_state<>''authorized'' or r.expires_at>clock_timestamp()%'
  from pg_proc where oid='public.correct_sale(jsonb)'::regprocedure),
  'STATIC: correct_sale ignores only an expired authorized refund; executing and executed refunds remain blocking');
select is(encode(extensions.digest(pg_get_functiondef('private.read_sale_tender_view()'::regprocedure),'sha256'),'hex'),
  '27031f9ca0bcb830a450c9c5841e74804984a0737a645d72981383023cc63818','correction-aware tender reader preserves the cash count visibility gate');
select is(encode(extensions.digest(pg_get_functiondef('private.sale_correction_cash_custody(uuid,uuid,uuid)'::regprocedure),'sha256'),'hex'),
  'ddcdf66076c6bb02a41bae0e5aad62a0b18c908e65755701ddeea413ed4b1d72','cash custody selector is exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)'::regprocedure),'sha256'),'hex'),
  '9de4bdbf1f758331b72d725a9488e87c8a1571da6a22ecced090b5a42adec17e','stock overlap selector is exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('private.stock_count_line_decision_state(uuid,uuid,uuid)'::regprocedure),'sha256'),'hex'),
  'b86d52c5b0020617958848ffe84f6faf37ca982daacaeffc872cb1e5553ee144','shared count decision state helper is exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('private.assert_amendment_event(uuid,uuid)'::regprocedure),'sha256'),'hex'),
  '27ad52432a980426cd59a2deaf060c2d6c154052b24cfbd617b2822a82d301de','refund-aware amendment conservation assertion is exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('private.assert_sale_correction_integrity(uuid,uuid)'::regprocedure),'sha256'),'hex'),
  'f075590b57b3171a1c55915093ec2321b77cd7f4c35f43e39138fd6493049fd5','correction effects assertion is exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('private.guard_sale_amendment_effect_movement()'::regprocedure),'sha256'),'hex'),
  '7523e7148816cd967fd4294163a1f3f77ff748e0cd369b670b191623b2f5a2ba','cash and stock effect guard is exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('private.guard_sale_amendment_overlap_claim()'::regprocedure),'sha256'),'hex'),
  '477e1ddd2c0221edf8dadce29c1236256eef6a197a10f783802f1541fb4b0fc7','overlap capacity guard is exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('private.guard_sale_amendment_child_write()'::regprocedure),'sha256'),'hex'),
  '267e2a369dddf80413bf5b5724ece86955dc3e5b6ae0a9bd0c7de42180a9b85e','late amendment child guard is exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('private.reject_sale_amendment_overlap_truncate()'::regprocedure),'sha256'),'hex'),
  'c288d13f6249ec2f275a32385610daf55ed4e50cae1a4b59ef949f6c45a117dd','overlap claim truncate guard is exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('private.guard_inventory_movement()'::regprocedure),'sha256'),'hex'),
  '6a4c499f02ec4750906d50c953a3679c1a6706d7213e5dd9c3d682c0777de4eb','inventory operation authority is exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('private.check_sale_correction_integrity()'::regprocedure),'sha256'),'hex'),
  'd92bfc08abd03beadfb0270f7b5b9b0292ab11943a589b28f0e7153d9f128f6d','deferred correction assertion is exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('private.effective_sale_lines(uuid,uuid)'::regprocedure),'sha256'),'hex'),
  'e5b8915abba255e5b110622e67b10b1e951db614d8143008518c108548b887dd','effective line economics are exactly pinned');
select is(encode(extensions.digest(pg_get_functiondef('private.effective_sale_tenders(uuid,uuid)'::regprocedure),'sha256'),'hex'),
  '1d1c7aeef06f240a50d4d292b321637877ca996eeb86e3bfa38767c2bb9a73c8','effective tender economics are exactly pinned');
select ok(not exists(select 1 from pg_catalog.pg_proc p
    cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
  where p.oid in ('private.cash_session_basis(uuid,uuid)'::regprocedure,
      'private.cash_session_basis_legacy(uuid,uuid)'::regprocedure)
    and acl.privilege_type='EXECUTE'
    and (acl.grantee=0 or acl.grantee in (select r.oid from pg_catalog.pg_roles r
      where r.rolname in ('anon','authenticated','service_role')))),
  'cash basis helpers have no PUBLIC, anon, authenticated or service_role EXECUTE grants');
select ok(not has_function_privilege('anon','private.cash_session_basis(uuid,uuid)','EXECUTE')
  and not has_function_privilege('authenticated','private.cash_session_basis(uuid,uuid)','EXECUTE')
  and not has_function_privilege('service_role','private.cash_session_basis(uuid,uuid)','EXECUTE'),
  'cash basis helper cannot be directly executed by application roles');
select ok(pg_get_functiondef('private.assert_amendment_ledger_semantics()'::regprocedure) like '%28a72798c4620ffb7be3f48b63e6c43e1c616d50e74a70353905524e2b19b1e5%'
  and pg_get_functiondef('private.assert_amendment_ledger_semantics()'::regprocedure) not like '%c6d0dafb9e9f53fceb91429842981d7188cc681a91f1469edc72fa737ae17a26%',
  'the inherited 13.0B capability helper pins the corrected effective-line digest');
create function pg_temp.secdef_function_hash(target_function regprocedure) returns text language sql security definer set search_path=''
as $$ select encode(extensions.digest(pg_catalog.pg_get_functiondef(target_function),'sha256'),'hex') $$;
revoke all on function pg_temp.secdef_function_hash(regprocedure) from public;
select is(pg_temp.secdef_function_hash('private.effective_sale_lines(uuid,uuid)'::regprocedure),'28a72798c4620ffb7be3f48b63e6c43e1c616d50e74a70353905524e2b19b1e5',
  'SECURITY DEFINER lookup returns the same effective-line digest as direct lookup');
select is(pg_temp.secdef_function_hash('private.assert_amendment_event(uuid,uuid)'::regprocedure),'27ad52432a980426cd59a2deaf060c2d6c154052b24cfbd617b2822a82d301de',
  'SECURITY DEFINER lookup returns the canonical amendment assertion digest');
select lives_ok($$select private.assert_closing_regime_capabilities()$$,'the full cumulative capability chain accepts the intact correction implementation');
select is(encode(extensions.digest(pg_get_functiondef('private.effective_sale_lines(uuid,uuid)'::regprocedure),'sha256'),'hex'),
  'e5b8915abba255e5b110622e67b10b1e951db614d8143008518c108548b887dd','effective line definition remains unchanged after capability-chain execution');

grant execute on function private.cash_session_basis(uuid,uuid) to authenticated;
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'M4: a recreated or broadened cash basis EXECUTE grant fails the capability manifest');
revoke all on function private.cash_session_basis(uuid,uuid) from authenticated;
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restoring the narrow cash basis ACL restores capability activation');

create temporary table capability_function_backup(definition text);
insert into capability_function_backup select pg_get_functiondef('private.guard_sale_amendment_effect_movement()'::regprocedure);
create or replace function private.guard_sale_amendment_effect_movement()
returns trigger language plpgsql security definer set search_path=''
as $function$ begin return new; end $function$;
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'present but weakened effect trigger function is rejected by the exact semantic fingerprint');
do $restore$
begin execute (select definition from capability_function_backup); end
$restore$;
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restoring the exact effect guard restores capability activation');

create temporary table cash_basis_backup(definition text);
insert into cash_basis_backup select pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure);
create or replace function private.cash_session_basis(target_shop uuid,target_session uuid)
returns table(basis_cents bigint,basis_source text)
language sql stable security definer set search_path=''
as $function$ select 0::bigint,'prior_count'::text $function$;
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened cash basis fails the cumulative capability manifest');
do $restore_cash_basis$
begin execute (select definition from cash_basis_backup); end
$restore_cash_basis$;
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restoring the proven cash basis restores capability activation');
select is(encode(extensions.digest(pg_get_functiondef('private.effective_sale_lines(uuid,uuid)'::regprocedure),'sha256'),'hex'),
  'e5b8915abba255e5b110622e67b10b1e951db614d8143008518c108548b887dd','effective line definition remains unchanged after effect-guard mutation');

create temporary table capability_constraint_backup(definition text);
insert into capability_constraint_backup
  select pg_get_constraintdef(oid) from pg_constraint
  where conrelid='public.cash_movements'::regclass and conname='cash_movements_movement_type_check';
alter table public.cash_movements drop constraint cash_movements_movement_type_check;
alter table public.cash_movements add constraint cash_movements_movement_type_check
  check (movement_type in ('cash_sale','cash_expense','bank_deposit','cash_repayment','cash_correction','cash_refund','cash_refund_test'));
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'present but widened cash movement domain is rejected by the exact domain manifest');
do $restore$
begin
  execute 'alter table public.cash_movements drop constraint cash_movements_movement_type_check';
  execute 'alter table public.cash_movements add constraint cash_movements_movement_type_check '
    ||(select definition from capability_constraint_backup);
end
$restore$;
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restoring the exact cash movement domain restores capability activation');

create temporary table inventory_domain_backup(definition text);
insert into inventory_domain_backup
  select pg_get_constraintdef(oid) from pg_constraint
  where conrelid='public.inventory_movements'::regclass and conname='inventory_movements_movement_type_check';
alter table public.inventory_movements drop constraint inventory_movements_movement_type_check;
alter table public.inventory_movements add constraint inventory_movements_movement_type_check
  check (movement_type in ('opening_balance','receipt','conversion_output','sale','conversion_input','write_off',
    'count_adjustment','correction_restore','correction_replace','refund_restore','return_restock'));
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'present but widened inventory movement domain is rejected by the exact domain manifest');
do $restore_inventory_domain$
begin
  execute 'alter table public.inventory_movements drop constraint inventory_movements_movement_type_check';
  execute 'alter table public.inventory_movements add constraint inventory_movements_movement_type_check '
    ||(select definition from inventory_domain_backup);
end
$restore_inventory_domain$;
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restoring the exact inventory movement domain restores capability activation');

create temporary table claim_fk_backup(definition text);
insert into claim_fk_backup select pg_get_constraintdef(oid) from pg_constraint
  where conrelid='public.sale_amendment_inventory_overlap_claims'::regclass
    and conname='sale_amendment_inventory_claim_count_line_fkey';
alter table public.sale_amendment_inventory_overlap_claims
  drop constraint sale_amendment_inventory_claim_count_line_fkey;
alter table public.sale_amendment_inventory_overlap_claims
  add constraint sale_amendment_inventory_claim_count_line_fkey
  foreign key (shop_id,count_id) references public.stock_counts(shop_id,id) on delete restrict;
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened count-line composite FK fails the capability manifest');
do $restore_claim_fk$
begin
  execute 'alter table public.sale_amendment_inventory_overlap_claims drop constraint sale_amendment_inventory_claim_count_line_fkey';
  execute 'alter table public.sale_amendment_inventory_overlap_claims add constraint sale_amendment_inventory_claim_count_line_fkey '
    ||(select definition from claim_fk_backup);
end
$restore_claim_fk$;
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restoring exact count-line binding restores capability activation');

create temporary table inventory_fk_backup(definition text);
insert into inventory_fk_backup select pg_get_constraintdef(oid) from pg_constraint
  where conrelid='public.inventory_movements'::regclass and conname='inventory_movements_amendment_source_fkey';
alter table public.inventory_movements drop constraint inventory_movements_amendment_source_fkey;
alter table public.inventory_movements add constraint inventory_movements_amendment_source_fkey
  foreign key (shop_id) references public.shops(id) on delete restrict;
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened amendment inventory FK fails the capability manifest');
do $restore_inventory_fk$
begin
  execute 'alter table public.inventory_movements drop constraint inventory_movements_amendment_source_fkey';
  execute 'alter table public.inventory_movements add constraint inventory_movements_amendment_source_fkey '
    ||(select definition from inventory_fk_backup);
end
$restore_inventory_fk$;
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restoring exact amendment inventory binding restores capability activation');

create temporary table cash_fk_backup(definition text);
insert into cash_fk_backup select pg_get_constraintdef(oid) from pg_constraint
  where conrelid='public.cash_movements'::regclass and conname='cash_movements_amendment_tender_fkey';
alter table public.cash_movements drop constraint cash_movements_amendment_tender_fkey;
alter table public.cash_movements add constraint cash_movements_amendment_tender_fkey
  foreign key (shop_id) references public.shops(id) on delete restrict;
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened amendment cash FK fails the capability manifest');
do $restore_cash_fk$
begin
  execute 'alter table public.cash_movements drop constraint cash_movements_amendment_tender_fkey';
  execute 'alter table public.cash_movements add constraint cash_movements_amendment_tender_fkey '
    ||(select definition from cash_fk_backup);
end
$restore_cash_fk$;
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restoring exact amendment cash binding restores capability activation');

create temporary table amendment_fk_backup(relid oid not null,constraint_name text not null,definition text not null);
create function pg_temp.weaken_amendment_fk(target_rel regclass,target_name text)
returns void language plpgsql as $function$
declare definition text;
begin
  select pg_get_constraintdef(c.oid) into definition from pg_constraint c
  where c.conrelid=target_rel and c.conname=target_name and c.contype='f';
  if definition is null then raise exception 'missing_fk:%',target_name; end if;
  insert into amendment_fk_backup values(target_rel::oid,target_name,definition);
  execute format('alter table %s drop constraint %I',target_rel,target_name);
  execute format('alter table %s add constraint %I foreign key (shop_id) references public.shops(id) on delete restrict',target_rel,target_name);
end
$function$;
revoke all on function pg_temp.weaken_amendment_fk(regclass,text) from public;
create function pg_temp.restore_amendment_fk(target_rel regclass,target_name text)
returns void language plpgsql as $function$
begin
  execute format('alter table %s drop constraint %I',target_rel,target_name);
  execute format('alter table %s add constraint %I %s',target_rel,target_name,
    (select definition from amendment_fk_backup where relid=target_rel::oid and constraint_name=target_name));
  delete from amendment_fk_backup where relid=target_rel::oid and constraint_name=target_name;
end
$function$;
revoke all on function pg_temp.restore_amendment_fk(regclass,text) from public;

select pg_temp.weaken_amendment_fk('public.sale_amendments'::regclass,'sale_amendments_operation_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened correction-operation binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendments'::regclass,'sale_amendments_operation_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored correction-operation binding passes');

select pg_temp.weaken_amendment_fk('public.sale_amendments'::regclass,'sale_amendments_original_sale_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened original-sale binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendments'::regclass,'sale_amendments_original_sale_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored original-sale binding passes');

select pg_temp.weaken_amendment_fk('public.sale_amendments'::regclass,'sale_amendments_event_session_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened event-session binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendments'::regclass,'sale_amendments_event_session_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored event-session binding passes');

select pg_temp.weaken_amendment_fk('public.sale_amendment_lines'::regclass,'sale_amendment_lines_event_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened amendment-line event binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendment_lines'::regclass,'sale_amendment_lines_event_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored amendment-line event binding passes');

select pg_temp.weaken_amendment_fk('public.sale_amendment_lines'::regclass,'sale_amendment_lines_original_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened original-line binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendment_lines'::regclass,'sale_amendment_lines_original_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored original-line binding passes');

select pg_temp.weaken_amendment_fk('public.sale_amendment_lines'::regclass,'sale_amendment_lines_product_snapshot_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened product snapshot binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendment_lines'::regclass,'sale_amendment_lines_product_snapshot_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored product snapshot binding passes');

select pg_temp.weaken_amendment_fk('public.sale_amendment_lines'::regclass,'sale_amendment_lines_price_provenance_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened price provenance binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendment_lines'::regclass,'sale_amendment_lines_price_provenance_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored price provenance binding passes');

select pg_temp.weaken_amendment_fk('public.sale_amendment_lines'::regclass,'sale_amendment_lines_prior_amendment_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened prior-amendment binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendment_lines'::regclass,'sale_amendment_lines_prior_amendment_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored prior-amendment binding passes');

select pg_temp.weaken_amendment_fk('public.sale_amendment_lines'::regclass,'sale_amendment_lines_overlap_count_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened overlap-count binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendment_lines'::regclass,'sale_amendment_lines_overlap_count_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored overlap-count binding passes');

select pg_temp.weaken_amendment_fk('public.sale_amendment_tenders'::regclass,'sale_amendment_tenders_event_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened amendment-tender event binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendment_tenders'::regclass,'sale_amendment_tenders_event_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored amendment-tender event binding passes');

select pg_temp.weaken_amendment_fk('public.sale_amendment_inventory_overlap_claims'::regclass,'sale_amendment_inventory_claim_event_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened overlap-claim event binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendment_inventory_overlap_claims'::regclass,'sale_amendment_inventory_claim_event_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored overlap-claim event binding passes');

select pg_temp.weaken_amendment_fk('public.sale_amendment_inventory_overlap_claims'::regclass,'sale_amendment_inventory_claim_line_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened overlap-claim correction-line binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendment_inventory_overlap_claims'::regclass,'sale_amendment_inventory_claim_line_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored overlap-claim correction-line binding passes');

select pg_temp.weaken_amendment_fk('public.sale_amendment_inventory_overlap_claims'::regclass,'sale_amendment_inventory_claim_decision_fkey');
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened overlap-claim decision binding is rejected');
select pg_temp.restore_amendment_fk('public.sale_amendment_inventory_overlap_claims'::regclass,'sale_amendment_inventory_claim_decision_fkey');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restored overlap-claim decision binding passes');

create temporary table tender_reader_backup(definition text);
insert into tender_reader_backup select pg_get_functiondef('private.read_sale_tender_view()'::regprocedure);
create or replace function private.read_sale_tender_view() returns setof private._sale_tender_view
language sql stable security definer set search_path=''
as $function$ select v from private._sale_tender_view v $function$;
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'a present but weakened tender reader fails the correction consumer manifest');
do $restore_tender_reader$
begin execute (select definition from tender_reader_backup); end
$restore_tender_reader$;
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restoring the protected cash visibility reader restores the capability manifest');

create temporary table overlap_selector_backup(definition text);
insert into overlap_selector_backup
  select pg_get_functiondef('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)'::regprocedure);
create or replace function private.sale_correction_stock_overlap(target_shop uuid,target_sale uuid,target_source_kind text,
  target_source_line uuid,target_session uuid,target_quantity numeric)
returns table(disposition text,count_id uuid,decision_line_id uuid)
language sql security definer set search_path=''
as $function$ select 'absorbed'::text,null::uuid,null::uuid $function$;
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'present but weakened stock overlap selector is rejected by the exact semantic fingerprint');
do $restore_overlap_selector$
begin execute (select definition from overlap_selector_backup); end
$restore_overlap_selector$;
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restoring the count proof selector restores capability activation');

create temporary table overlap_guard_backup(definition text);
insert into overlap_guard_backup select pg_get_functiondef('private.guard_sale_amendment_overlap_claim()'::regprocedure);
create or replace function private.guard_sale_amendment_overlap_claim()
returns trigger language plpgsql security definer set search_path=''
as $function$ begin return new; end $function$;
select throws_ok($$select private.assert_sprint13c_capabilities()$$,'P0001','closing_regime_capabilities_incomplete',
  'present but weakened count claim capacity guard is rejected by the exact semantic fingerprint');
do $restore_overlap_guard$
begin execute (select definition from overlap_guard_backup); end
$restore_overlap_guard$;
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'restoring the immutable count claim guard restores capability activation');

select * from finish();
rollback;
