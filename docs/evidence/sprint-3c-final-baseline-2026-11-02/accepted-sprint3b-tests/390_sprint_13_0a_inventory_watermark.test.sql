begin;
select no_plan();

select has_column('public','inventory_movements','ledger_seq','physical movements have a canonical ledger sequence');
select has_column('public','inventory_movements','ledger_seq_basis','movement sequence provenance is explicit');
select has_column('public','stock_counts','inventory_ledger_watermark','stock counts persist an inventory watermark');
select has_column('public','stock_counts','inventory_watermark_basis','stock count watermark provenance is explicit');
select ok((select attnotnull from pg_catalog.pg_attribute where attrelid='public.stock_counts'::regclass and attname='inventory_watermark_basis'),'watermark basis is required');
select ok((select not attnotnull from pg_catalog.pg_attribute where attrelid='public.stock_counts'::regclass and attname='inventory_ledger_watermark'),'legacy watermark can remain NULL');
select ok(exists(select 1 from pg_catalog.pg_index i where i.indrelid='public.inventory_movements'::regclass and i.indisunique and i.indisvalid and pg_catalog.pg_get_indexdef(i.indexrelid) like '%(ledger_seq)%'),'non-NULL movement sequence values are unique');
select ok(not has_table_privilege('authenticated','public.inventory_movements','update') and not has_table_privilege('service_role','public.inventory_movements','update'),'neither clients nor service role can update the movement ledger');
select ok(not has_table_privilege('authenticated','public.stock_counts','update') and not has_table_privilege('service_role','public.stock_counts','update'),'neither clients nor service role can update count provenance');
select ok(exists(select 1 from pg_catalog.pg_trigger where tgrelid='public.inventory_movements'::regclass and tgname='inventory_movements_ledger_sequence' and tgenabled<>'D'),'movement sequencing trigger is enabled');
select ok(exists(select 1 from pg_catalog.pg_trigger where tgrelid='public.stock_counts'::regclass and tgname='stock_counts_watermark_capture' and tgenabled<>'D'),'count watermark capture trigger is enabled');

create temporary table watermark_pair_probe(
  basis text,
  watermark bigint,
  constraint watermark_pair_probe_ck check (
    basis in ('recorded','legacy_unrecorded') and
    ((basis='recorded' and watermark is not null and watermark>=0) or
     (basis='legacy_unrecorded' and watermark is null))
  )
);
select lives_ok($$insert into watermark_pair_probe values('recorded',0)$$,'recorded provenance accepts the empty-ledger watermark');
select lives_ok($$insert into watermark_pair_probe values('legacy_unrecorded',null)$$,'legacy count provenance remains unrecorded');
select throws_ok($$insert into watermark_pair_probe values('recorded',null)$$,'23514',null,'recorded count cannot have a NULL watermark');
select throws_ok($$insert into watermark_pair_probe values('legacy_unrecorded',0)$$,'23514',null,'legacy count cannot claim a watermark');
select throws_ok($$insert into watermark_pair_probe values('unknown',1)$$,'23514',null,'unknown watermark provenance is rejected');

select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',true);
select lives_ok($$select private.assert_closing_regime_capabilities()$$,'activation capability assertion accepts the complete 13.0A manifest');

create function pg_temp.removing_ck24_manifest_refuses_activation() returns boolean
language plpgsql security definer set search_path = '' as $function$
declare source text; changed text; detail text; refused boolean:=false;
begin
  source:=pg_catalog.pg_get_functiondef('private.assert_required_check_semantics()'::regprocedure);
  changed:=pg_catalog.replace(source,'ck24_entries:=ck24_entries+1;','ck24_entries:=ck24_entries;');
  if changed=source then raise exception 'test_ck24_manifest_entry_not_found'; end if;
  execute changed;
  begin
    perform private.assert_closing_regime_capabilities();
  exception when others then
    get stacked diagnostics detail=pg_exception_detail;
    if detail<>'check_manifest_incomplete:CK24' then raise; end if;
    refused:=true;
  end;
  execute source;
  return refused;
end;
$function$;
select ok(pg_temp.removing_ck24_manifest_refuses_activation(),'removing CK24 manifest coverage makes capability verification fail closed');

create function pg_temp.removing_watermark_pair_check_refuses_activation() returns boolean
language plpgsql security definer set search_path = '' as $function$
declare detail text; refused boolean:=false;
begin
  alter table public.stock_counts drop constraint stock_counts_inventory_watermark_pair_ck;
  begin
    perform private.assert_required_check_semantics();
  exception when others then
    get stacked diagnostics detail=pg_exception_detail;
    if detail<>'stock_evidence_check_missing:CK24' then raise; end if;
    refused:=true;
  end;
  alter table public.stock_counts add constraint stock_counts_inventory_watermark_pair_ck
    check (inventory_watermark_basis in ('recorded','legacy_unrecorded') and
      ((inventory_watermark_basis='recorded' and inventory_ledger_watermark is not null and inventory_ledger_watermark>=0) or
       (inventory_watermark_basis='legacy_unrecorded' and inventory_ledger_watermark is null)));
  return refused;
end;
$function$;
select ok(pg_temp.removing_watermark_pair_check_refuses_activation(),'dropping the actual watermark pairing CHECK makes capability verification fail closed');

create function pg_temp.disabling_manifested_trigger_refuses_activation(target_table regclass,target_trigger text) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare detail text; refused boolean:=false;
begin
  execute format('alter table %s disable trigger %I',target_table,target_trigger);
  begin
    perform private.assert_closing_regime_capabilities();
  exception when others then
    get stacked diagnostics detail=pg_exception_detail;
    if target_trigger in ('inventory_movements_ledger_sequence','stock_counts_watermark_capture') then
      if detail not in ('inventory_ledger_generation_incomplete','trigger_shape_invalid:'||target_table::text||'.'||target_trigger) then raise; end if;
    elsif detail<>'trigger_shape_invalid:'||target_table::text||'.'||target_trigger then raise;
    end if;
    refused:=true;
  end;
  execute format('alter table %s enable trigger %I',target_table,target_trigger);
  return refused;
end;
$function$;
select ok(pg_temp.disabling_manifested_trigger_refuses_activation('public.stock_counts'::regclass,'stock_counts_immutable'),
  'disabling the stock count immutability guard makes capability verification fail closed');
select ok(pg_temp.disabling_manifested_trigger_refuses_activation('public.inventory_movements'::regclass,'inventory_movements_guard'),
  'disabling the inventory movement immutability guard makes capability verification fail closed');
select ok(pg_temp.disabling_manifested_trigger_refuses_activation('public.inventory_movements'::regclass,'inventory_movements_ledger_sequence'),
  'disabling movement sequence generation makes capability verification fail closed');
select ok(pg_temp.disabling_manifested_trigger_refuses_activation('public.stock_counts'::regclass,'stock_counts_watermark_capture'),
  'disabling count watermark capture makes capability verification fail closed');

create function pg_temp.rebinding_generation_trigger_refuses_activation(target_table regclass,target_trigger text,canonical_function text) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare detail text; refused boolean:=false;
begin
  execute format('drop trigger %I on %s',target_trigger,target_table);
  execute format('create trigger %I before insert on %s for each row execute function private.guard_inventory_movement()',target_trigger,target_table);
  begin
    perform private.assert_closing_regime_capabilities();
  exception when others then
    get stacked diagnostics detail=pg_exception_detail;
    if detail<>'trigger_shape_invalid:'||target_table::text||'.'||target_trigger then raise; end if;
    refused:=true;
  end;
  execute format('drop trigger %I on %s',target_trigger,target_table);
  execute format('create trigger %I before insert on %s for each row execute function %s',target_trigger,target_table,canonical_function);
  return refused;
end;
$function$;
select ok(pg_temp.rebinding_generation_trigger_refuses_activation('public.inventory_movements'::regclass,'inventory_movements_ledger_sequence','private.assign_inventory_movement_ledger_seq()'),
  'rebinding movement sequence trigger to the wrong function fails capability verification');
select ok(pg_temp.rebinding_generation_trigger_refuses_activation('public.stock_counts'::regclass,'stock_counts_watermark_capture','private.capture_stock_count_inventory_watermark()'),
  'rebinding count watermark trigger to the wrong function fails capability verification');

create function pg_temp.replacing_generation_definition_refuses_activation(target_function regprocedure,replacement_definition text,expected_detail text) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare source text; detail text; refused boolean:=false; original_oid oid:=target_function::oid;
begin
  source:=pg_catalog.pg_get_functiondef(target_function);
  execute replacement_definition;
  if target_function::oid<>original_oid then raise exception 'test_mutation_changed_function_oid:%',target_function; end if;
  begin
    perform private.assert_closing_regime_capabilities();
  exception when others then
    get stacked diagnostics detail=pg_exception_detail;
    if detail<>expected_detail then raise; end if;
    refused:=true;
  end;
  execute source;
  return refused and target_function::oid=original_oid;
end;
$function$;
select ok(pg_temp.replacing_generation_definition_refuses_activation(
  'private.assign_inventory_movement_ledger_seq()'::regprocedure,
  $mutation$create or replace function private.assign_inventory_movement_ledger_seq() returns trigger language plpgsql security definer set search_path = '' as $function$ begin return new; end; $function$$mutation$,
  'inventory_sequence_semantics_invalid'),
  'M2 plain same-OID no-op sequence generator fails capability verification and is restored');
select ok(pg_temp.replacing_generation_definition_refuses_activation(
  'private.assign_inventory_movement_ledger_seq()'::regprocedure,
  $mutation$create or replace function private.assign_inventory_movement_ledger_seq() returns trigger language plpgsql security definer set search_path = '' as $function$ begin /* new.ledger_seq:=nextval('private.inventory_movement_ledger_seq'::regclass); new.ledger_seq_basis:='recorded'; */ return new; end; $function$$mutation$,
  'inventory_sequence_semantics_invalid'),
  'M3 comment-hidden sequence implementation fails capability verification and is restored');
select ok(pg_temp.replacing_generation_definition_refuses_activation(
  'private.assign_inventory_movement_ledger_seq()'::regprocedure,
  $mutation$create or replace function private.assign_inventory_movement_ledger_seq() returns trigger language plpgsql security definer set search_path = '' as $function$ begin if false then new.ledger_seq:=nextval('private.inventory_movement_ledger_seq'::regclass); new.ledger_seq_basis:='recorded'; end if; new.ledger_seq:=null; new.ledger_seq_basis:='legacy_unsequenced'; return new; end; $function$$mutation$,
  'inventory_sequence_semantics_invalid'),
  'M4 dead-code sequence implementation fails capability verification and is restored');
select ok(pg_temp.replacing_generation_definition_refuses_activation(
  'private.capture_stock_count_inventory_watermark()'::regprocedure,
  $mutation$create or replace function private.capture_stock_count_inventory_watermark() returns trigger language plpgsql security definer set search_path = '' as $function$ begin return new; end; $function$$mutation$,
  'inventory_watermark_capture_semantics_invalid'),
  'M6 plain same-OID no-op watermark capture fails capability verification and is restored');
select ok(pg_temp.replacing_generation_definition_refuses_activation(
  'private.capture_stock_count_inventory_watermark()'::regprocedure,
  $mutation$create or replace function private.capture_stock_count_inventory_watermark() returns trigger language plpgsql security definer set search_path = '' as $function$ begin /* select coalesce(max(m.ledger_seq),0) into new.inventory_ledger_watermark from public.inventory_movements m where m.shop_id=new.shop_id; new.inventory_watermark_basis:='recorded'; */ new.inventory_ledger_watermark:=-1; new.inventory_watermark_basis:='recorded'; return new; end; $function$$mutation$,
  'inventory_watermark_capture_semantics_invalid'),
  'M7 comment-hidden watermark implementation fails capability verification and is restored');
select ok(pg_temp.replacing_generation_definition_refuses_activation(
  'private.capture_stock_count_inventory_watermark()'::regprocedure,
  $mutation$create or replace function private.capture_stock_count_inventory_watermark() returns trigger language plpgsql security definer set search_path = '' as $function$ begin select coalesce(max(m.ledger_seq),0) into new.inventory_ledger_watermark from public.inventory_movements m where m.shop_id=new.shop_id; new.inventory_watermark_basis:='recorded'; new.inventory_ledger_watermark:=-1; return new; end; $function$$mutation$,
  'inventory_watermark_capture_semantics_invalid'),
  'M8 watermark override after canonical logic fails capability verification and is restored');

create function pg_temp.weakened_movement_basis_nullability_refuses_activation() returns boolean
language plpgsql security definer set search_path = '' as $function$
declare detail text; refused boolean:=false;
begin
  alter table public.inventory_movements alter column ledger_seq_basis drop not null;
  begin
    perform private.assert_required_check_semantics();
  exception when others then
    get stacked diagnostics detail=pg_exception_detail;
    if detail<>'inventory_watermark_nullability_invalid:public.inventory_movements.ledger_seq_basis (INV1)' then raise; end if;
    refused:=true;
  end;
  alter table public.inventory_movements alter column ledger_seq_basis set not null;
  return refused;
end;
$function$;
select ok(pg_temp.weakened_movement_basis_nullability_refuses_activation(),
  'weakening movement provenance NOT NULL makes capability verification fail closed');

create function pg_temp.real_watermark_pair_constraint_rejects_invalid_rows() returns boolean
language plpgsql security definer set search_path = '' as $function$
declare constraint_name text; refused_recorded_null boolean:=false; refused_legacy_value boolean:=false;
begin
  perform set_config('avyl.stock_count_write','trusted',true);
  -- Disable only the capture trigger so the table CHECK sees the invalid pairs
  -- supplied here. The immutable guard remains enabled and trusted for INSERT.
  alter table public.stock_counts disable trigger stock_counts_watermark_capture;
  begin
    insert into public.stock_counts(id,shop_id,shop_session_id,closing_attempt_seq,closing_history_id,operation_id,
      shop_count_ordinal,visibility_generation,blind_context_id,actor_user_id,actor_membership_id,device_id,
      inventory_watermark_basis,inventory_ledger_watermark)
    values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,gen_random_uuid(),gen_random_uuid(),1,1,
      gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'recorded',null);
  exception when check_violation then
    get stacked diagnostics constraint_name=constraint_name;
    if constraint_name<>'stock_counts_inventory_watermark_pair_ck' then raise; end if;
    refused_recorded_null:=true;
  end;
  begin
    insert into public.stock_counts(id,shop_id,shop_session_id,closing_attempt_seq,closing_history_id,operation_id,
      shop_count_ordinal,visibility_generation,blind_context_id,actor_user_id,actor_membership_id,device_id,
      inventory_watermark_basis,inventory_ledger_watermark)
    values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,gen_random_uuid(),gen_random_uuid(),1,1,
      gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'legacy_unrecorded',0);
  exception when check_violation then
    get stacked diagnostics constraint_name=constraint_name;
    if constraint_name<>'stock_counts_inventory_watermark_pair_ck' then raise; end if;
    refused_legacy_value:=true;
  end;
  alter table public.stock_counts enable trigger stock_counts_watermark_capture;
  perform set_config('avyl.stock_count_write','untrusted',true);
  return refused_recorded_null and refused_legacy_value;
end;
$function$;
select ok(pg_temp.real_watermark_pair_constraint_rejects_invalid_rows(),
  'the real stock_counts pairing CHECK rejects both invalid provenance/value combinations');

select * from finish();
rollback;
