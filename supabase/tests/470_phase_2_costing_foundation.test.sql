begin;
select no_plan();

select has_table('private','inventory_costing_activations','costing activation table exists in private schema');
select has_table('private','inventory_cost_entries','cost ledger table exists in private schema');
select has_column('private','inventory_cost_entries','quantity_numerator','quantity numerator is stored');
select has_column('private','inventory_cost_entries','quantity_denominator','quantity denominator is stored');
select has_column('private','inventory_cost_entries','value_minor_numerator','exact value numerator is stored');
select has_column('private','inventory_cost_entries','value_minor_denominator','exact value denominator is stored');
select has_column('private','inventory_cost_entries','cost_state','known/unknown coverage state is stored');
select has_column('private','inventory_cost_entries','movement_ledger_seq','movement sequence is linked');
select has_column('private','inventory_cost_entries','source_kind','source kind is explicit');
select has_column('private','inventory_cost_entries','source_id','source identity is explicit');
select has_column('private','inventory_cost_entries','actor_user_id','actor provenance is stored');
select has_column('private','inventory_cost_entries','operation_id','operation provenance is stored');

select ok((select count(*)=8 from pg_catalog.pg_attribute a
  where a.attrelid='private.inventory_cost_entries'::regclass
    and a.attname in ('quantity_numerator','quantity_denominator','costed_quantity_numerator',
      'costed_quantity_denominator','uncosted_quantity_numerator','uncosted_quantity_denominator',
      'value_minor_numerator','value_minor_denominator')
    and a.atttypid='numeric'::regtype and a.atttypmod=-1 and not a.attisdropped),
  'all quantity and money rational components use unconstrained exact NUMERIC');
select ok((select count(*)=0 from private.inventory_costing_activations),
  'migration seeds no active shops');
select ok((select relrowsecurity and relforcerowsecurity from pg_catalog.pg_class
  where oid='private.inventory_costing_activations'::regclass),
  'activation table has enabled and forced RLS');
select ok((select relrowsecurity and relforcerowsecurity from pg_catalog.pg_class
  where oid='private.inventory_cost_entries'::regclass),
  'cost ledger has enabled and forced RLS');

select ok(exists(select 1 from pg_catalog.pg_constraint c
  where c.conrelid='private.inventory_cost_entries'::regclass and c.contype='f'
    and c.confrelid='public.products'::regclass and array_length(c.conkey,1)=4),
  'product foreign key binds product, shop, kind, and unit');
select ok(exists(select 1 from pg_catalog.pg_constraint c
  where c.conrelid='private.inventory_cost_entries'::regclass and c.contype='f'
    and c.confrelid='public.operations'::regclass and array_length(c.conkey,1)=4),
  'operation foreign key binds shop, operation, session, and actor');
select ok(exists(select 1 from pg_catalog.pg_constraint c
  where c.conrelid='private.inventory_cost_entries'::regclass and c.contype='f'
    and c.confrelid='public.inventory_movements'::regclass and array_length(c.conkey,1)=3),
  'movement foreign key binds shop, immutable movement id, and ledger sequence');
select ok(exists(select 1 from pg_catalog.pg_constraint c
  where c.conrelid='private.inventory_cost_entries'::regclass
    and c.conname='inventory_cost_entries_quantity_conservation_ck'),
  'costed and uncosted rational quantities must reconcile exactly');
select ok(position('ESTIMATED' in (select pg_catalog.pg_get_constraintdef(c.oid)
  from pg_catalog.pg_constraint c where c.conrelid='private.inventory_cost_entries'::regclass
    and c.conname='inventory_cost_entries_cost_state_shape_ck'))=0,
  'the inert ledger has no unapproved ESTIMATED cost state');
select ok(exists(select 1 from pg_catalog.pg_trigger t
  where t.tgrelid='private.inventory_cost_entries'::regclass
    and t.tgname='inventory_cost_entries_source_check' and not t.tgisinternal),
  'cost entry insert checks the authoritative source record');
select ok(exists(select 1 from pg_catalog.pg_index i
  where i.indexrelid='private.inventory_cost_entries_one_movement_uidx'::regclass
    and i.indisunique and i.indpred is not null),
  'at most one authoritative movement entry can link one inventory movement');

select ok(has_table_privilege('authenticated','private.inventory_cost_entries','SELECT'),
  'authenticated role has only the RLS-filtered read capability');
select ok(not has_table_privilege('authenticated','private.inventory_cost_entries','INSERT')
  and not has_table_privilege('authenticated','private.inventory_cost_entries','UPDATE')
  and not has_table_privilege('authenticated','private.inventory_cost_entries','DELETE')
  and not has_table_privilege('authenticated','private.inventory_cost_entries','TRUNCATE'),
  'authenticated role cannot write, mutate, or truncate cost entries');
select ok(not has_table_privilege('anon','private.inventory_cost_entries','SELECT')
  and not has_table_privilege('anon','private.inventory_costing_activations','SELECT'),
  'anonymous role cannot read either costing table');
select ok(not has_table_privilege('service_role','private.inventory_cost_entries','SELECT')
  and not has_table_privilege('service_role','private.inventory_costing_activations','SELECT')
  and not has_table_privilege('service_role','private.inventory_cost_entries','INSERT'),
  'service_role has no costing table access');
select ok((select count(*)=2 from pg_catalog.pg_policies p
  where p.schemaname='private' and p.tablename in ('inventory_costing_activations','inventory_cost_entries')
    and p.cmd='SELECT' and position('owner' in p.qual)>0 and position('revoked_at' in p.qual)>0),
  'both read policies require active Owner membership');

select ok(exists(select 1 from pg_catalog.pg_trigger t
  where t.tgrelid='private.inventory_cost_entries'::regclass
    and t.tgname='inventory_cost_entries_immutable' and not t.tgisinternal),
  'cost entries have an immutable update/delete guard');
select ok(exists(select 1 from pg_catalog.pg_trigger t
  where t.tgrelid='private.inventory_costing_activations'::regclass
    and t.tgname='inventory_costing_activations_immutable' and not t.tgisinternal),
  'activation records have an immutable update/delete guard');
select ok(exists(select 1 from pg_catalog.pg_trigger t
  where t.tgrelid='private.inventory_cost_entries'::regclass
    and t.tgname='inventory_cost_entries_no_truncate' and not t.tgisinternal),
  'cost entries reject TRUNCATE through the existing inventory immutability guard');
-- Batch 1B integrates capture through exactly these two triggers (plus a deferred check on cost
-- entries); they are inert for any shop without an activation row (suite 472).
select is((select array_agg(t.tgname::text order by t.tgname) from pg_catalog.pg_trigger t
  where t.tgrelid='public.inventory_movements'::regclass and t.tgname ilike '%cost%'),
  array['inventory_movements_cost_capture','inventory_movements_cost_verify'],
  'only the Batch 1B capture and verification triggers touch inventory movements');
select is((select array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text)
  from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname ilike '%cost%activ%'),
  array['inventory_costing_activate(jsonb)'],
  'the sole public costing activation RPC is the authorized Owner wrapper');
select ok((select p.prosecdef and p.proconfig @> array['search_path=""']
      and has_function_privilege('authenticated',p.oid,'EXECUTE')
      and not has_function_privilege('anon',p.oid,'EXECUTE')
      and not has_function_privilege('service_role',p.oid,'EXECUTE')
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname='inventory_costing_activate'
      and p.proargtypes='3802'::oidvector),
  'activation is exposed only through the pinned authenticated Owner wrapper, not anon or service_role');
select ok(not exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in ('create_sale','purchase_receive','purchase_record_emergency',
      'inventory_opening_balance','inventory_convert','inventory_write_off','stock_reconciliation_decide')
    and position('inventory_cost_entries' in pg_catalog.pg_get_functiondef(p.oid))>0),
  'current stock writers remain independent of the dormant cost ledger');
select ok(not exists(select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  where p.proname like 'worker_sync_snapshot%' and position('inventory_cost_entries' in pg_catalog.pg_get_functiondef(p.oid))>0),
  'Worker sync snapshots do not reference cost records');

set local role authenticated;
select throws_ok($$insert into private.inventory_costing_activations
  (shop_id,activation_id,activated_at,activated_by,operation_id,shop_session_id,calculation_contract_version)
  values ('b2000000-0000-4000-8000-000000000001','b2100000-0000-4000-8000-000000000001',now(),
    'b2200000-0000-4000-8000-000000000001','b2300000-0000-4000-8000-000000000001',
    'b2400000-0000-4000-8000-000000000001','luna.wac.v1')$$,
  '42501',null,'application role cannot insert an activation');
reset role;

select is((10000::numeric+20000::numeric)/(10::numeric+10),1500::numeric,
  'SQL numeric local L1 WAC example equals the domain fixture result');
select is(1000::numeric*1::numeric/2::numeric,500::numeric,
  'SQL numeric mixed-cost half allocation matches the domain fixture');
with input as (
  select 2000000::numeric value_subminor,1001::numeric total_quantity_milli,1::numeric issue_quantity_milli
), exact as (
  select value_subminor*issue_quantity_milli numerator,total_quantity_milli denominator,value_subminor
  from input
), quotient as (
  select numerator,div(numerator,denominator) base,mod(numerator,denominator) remainder,
    denominator,value_subminor
  from exact
), rounded as (
  select base+case when remainder*2>denominator or
      (remainder*2=denominator and mod(base,2)=1) then 1 else 0 end issue_cost,
    numerator,denominator,value_subminor
  from quotient
)
select is((select issue_cost from rounded),1998::numeric,
  'SQL integer half-even bounded issue agrees with the domain precision vector');
with input as (
  select 2000000::numeric value_subminor,1001::numeric total_quantity_milli,1::numeric issue_quantity_milli
), calc as (
  select value_subminor*issue_quantity_milli numerator,total_quantity_milli denominator,value_subminor
  from input
), rounded as (
  select div(numerator,denominator)+case when mod(numerator,denominator)*2>denominator or
      (mod(numerator,denominator)*2=denominator and mod(div(numerator,denominator),2)=1)
      then 1 else 0 end issue_cost,numerator,denominator,value_subminor
  from calc
)
select is((select numerator-issue_cost*denominator from rounded),2::numeric,
  'SQL retains the exact signed per-movement residual numerator');
with input as (
  select 2000000::numeric value_subminor,1001::numeric total_quantity_milli,1::numeric issue_quantity_milli
), calc as (
  select value_subminor*issue_quantity_milli numerator,total_quantity_milli denominator,value_subminor
  from input
), rounded as (
  select div(numerator,denominator)+case when mod(numerator,denominator)*2>denominator or
      (mod(numerator,denominator)*2=denominator and mod(div(numerator,denominator),2)=1)
      then 1 else 0 end issue_cost,numerator,denominator,value_subminor
  from calc
)
select is((select issue_cost+(value_subminor-issue_cost) from rounded),2000000::numeric,
  'SQL bounded posting conserves the complete micro-minor inventory value');

-- Transaction-local test identities exercise the Owner-only RLS predicate against a real row.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('b2200000-0000-4000-8000-000000000001','authenticated','authenticated','cost-owner@example.test','',now(),'{}','{}'),
 ('b2200000-0000-4000-8000-000000000002','authenticated','authenticated','cost-worker@example.test','',now(),'{}','{}'),
 ('b2200000-0000-4000-8000-000000000003','authenticated','authenticated','other-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('b2000000-0000-4000-8000-000000000001','Cost privacy fixture'),
 ('b2000000-0000-4000-8000-000000000002','Other shop fixture');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('b2500000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000001','owner'),
 ('b2500000-0000-4000-8000-000000000002','b2000000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000002','worker'),
 ('b2500000-0000-4000-8000-000000000003','b2000000-0000-4000-8000-000000000002','b2200000-0000-4000-8000-000000000003','owner');

set local session_replication_role=replica;
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date) values
 ('b2400000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001','active',now(),
  'b2200000-0000-4000-8000-000000000001',(now() at time zone 'Africa/Johannesburg')::date);
insert into public.devices(shop_id,id,first_seen_by) values
 ('b2000000-0000-4000-8000-000000000001','b2600000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000001'),
 ('b2000000-0000-4000-8000-000000000001','b2600000-0000-4000-8000-000000000002','b2200000-0000-4000-8000-000000000001');
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,
  hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,
  state,result_code,processed_at) values
 ('b2000000-0000-4000-8000-000000000001','b2300000-0000-4000-8000-000000000001','sale.create',1,1,
  decode(repeat('a',64),'hex'),1,'b2200000-0000-4000-8000-000000000001','owner',
  'b2600000-0000-4000-8000-000000000001',1,'b2400000-0000-4000-8000-000000000001',now(),
  'Africa/Johannesburg','accepted','ok',now()),
 ('b2000000-0000-4000-8000-000000000001','b2300000-0000-4000-8000-000000000002','sale.create',1,1,
  decode(repeat('b',64),'hex'),1,'b2200000-0000-4000-8000-000000000001','owner',
  'b2600000-0000-4000-8000-000000000002',1,'b2400000-0000-4000-8000-000000000001',now(),
  'Africa/Johannesburg','accepted','ok',now());
insert into public.products(id,shop_id,name,kind,unit_code,pricing_mode,created_by,updated_by) values
 ('b2700000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001','Cost test product','physical','each','fixed',
  'b2200000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000001'),
 ('b2700000-0000-4000-8000-000000000002','b2000000-0000-4000-8000-000000000001','Other cost test product','physical','each','fixed',
  'b2200000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000001'),
 ('b2700000-0000-4000-8000-000000000003','b2000000-0000-4000-8000-000000000002','Other shop cost test product','physical','each','fixed',
  'b2200000-0000-4000-8000-000000000003','b2200000-0000-4000-8000-000000000003');
insert into public.product_prices(id,product_id,shop_id,price_cents,created_by) values
 ('b2a00000-0000-4000-8000-000000000001','b2700000-0000-4000-8000-000000000001',
  'b2000000-0000-4000-8000-000000000001',125,'b2200000-0000-4000-8000-000000000001');
insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents) values
 ('b2900000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001',
  'b2300000-0000-4000-8000-000000000001','b2400000-0000-4000-8000-000000000001',
  'b2200000-0000-4000-8000-000000000001',125);
insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,
  pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id) values
 ('b2800000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001',
  'b2900000-0000-4000-8000-000000000001',1,'b2700000-0000-4000-8000-000000000001','Cost test product',
  'physical','each','fixed',1,125,125,'b2a00000-0000-4000-8000-000000000001');
insert into public.inventory_movements(id,shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
  sale_line_id,operation_id,shop_session_id,actor_user_id,ledger_seq,ledger_seq_basis) values
 ('b2b00000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001',
  'b2700000-0000-4000-8000-000000000001','physical','each',-1,'sale',
  'b2800000-0000-4000-8000-000000000001','b2300000-0000-4000-8000-000000000001',
  'b2400000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000001',9223372036854775000,'recorded');
insert into private.inventory_costing_activations(
  shop_id,activation_id,activated_at,activated_by,operation_id,shop_session_id,calculation_contract_version
) values (
  'b2000000-0000-4000-8000-000000000001','b2100000-0000-4000-8000-000000000001',now(),
  'b2200000-0000-4000-8000-000000000001','b2300000-0000-4000-8000-000000000001',
  'b2400000-0000-4000-8000-000000000001','luna.wac.v1'
);
set local session_replication_role=origin;
insert into private.inventory_cost_entries(
  shop_id,entry_id,entry_purpose,activation_id,calculation_contract_version,product_id,product_kind,unit_code,
  cost_state,quantity_numerator,quantity_denominator,costed_quantity_numerator,costed_quantity_denominator,
  uncosted_quantity_numerator,uncosted_quantity_denominator,value_minor_numerator,value_minor_denominator,
  movement_id,movement_ledger_seq,sale_line_id,source_kind,source_id,operation_id,shop_session_id,actor_user_id
) values (
  'b2000000-0000-4000-8000-000000000001','b2600000-0000-4000-8000-000000000001','sale_snapshot',
  'b2100000-0000-4000-8000-000000000001',
  'luna.wac.v1','b2700000-0000-4000-8000-000000000001','physical','each','KNOWN',
  1,1,1,1,0,1,125,1,null,null,'b2800000-0000-4000-8000-000000000001','sale_line',
  'b2800000-0000-4000-8000-000000000001','b2300000-0000-4000-8000-000000000001',
  'b2400000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000001'
);
insert into private.inventory_cost_entries(
  shop_id,entry_id,entry_purpose,activation_id,calculation_contract_version,product_id,product_kind,unit_code,
  cost_state,quantity_numerator,quantity_denominator,costed_quantity_numerator,costed_quantity_denominator,
  uncosted_quantity_numerator,uncosted_quantity_denominator,value_minor_numerator,value_minor_denominator,
  movement_id,movement_ledger_seq,source_kind,source_id,operation_id,shop_session_id,actor_user_id
) values (
  'b2000000-0000-4000-8000-000000000001','b2600000-0000-4000-8000-000000000003','inventory_movement',
  'b2100000-0000-4000-8000-000000000001','luna.wac.v1','b2700000-0000-4000-8000-000000000001',
  'physical','each','KNOWN',-1,1,-1,1,0,1,-125,1,'b2b00000-0000-4000-8000-000000000001',
  9223372036854775000,'inventory_movement','b2b00000-0000-4000-8000-000000000001',
  'b2300000-0000-4000-8000-000000000001','b2400000-0000-4000-8000-000000000001',
  'b2200000-0000-4000-8000-000000000001'
);

create function pg_temp.try_cost_snapshot(p_shop uuid,p_product uuid,p_quantity numeric,
  p_operation uuid,p_session uuid,p_actor uuid,p_activation uuid,p_state text default 'KNOWN')
returns void language plpgsql as $function$
begin
  insert into private.inventory_cost_entries(shop_id,entry_purpose,activation_id,calculation_contract_version,
    product_id,product_kind,unit_code,cost_state,quantity_numerator,quantity_denominator,
    costed_quantity_numerator,costed_quantity_denominator,uncosted_quantity_numerator,
    uncosted_quantity_denominator,value_minor_numerator,value_minor_denominator,sale_line_id,
    source_kind,source_id,operation_id,shop_session_id,actor_user_id)
  values(p_shop,'sale_snapshot',p_activation,'luna.wac.v1',p_product,'physical','each',p_state,
    p_quantity,1,p_quantity,1,0,1,p_quantity*125,1,
    'b2800000-0000-4000-8000-000000000001','sale_line',
    'b2800000-0000-4000-8000-000000000001',p_operation,p_session,p_actor);
end;
$function$;

create function pg_temp.try_cost_movement(p_product uuid,p_quantity numeric,p_operation uuid)
returns void language plpgsql as $function$
begin
  insert into private.inventory_cost_entries(shop_id,entry_purpose,activation_id,calculation_contract_version,
    product_id,product_kind,unit_code,cost_state,quantity_numerator,quantity_denominator,
    costed_quantity_numerator,costed_quantity_denominator,uncosted_quantity_numerator,
    uncosted_quantity_denominator,value_minor_numerator,value_minor_denominator,movement_id,
    movement_ledger_seq,source_kind,source_id,operation_id,shop_session_id,actor_user_id)
  values('b2000000-0000-4000-8000-000000000001','inventory_movement',
    'b2100000-0000-4000-8000-000000000001','luna.wac.v1',p_product,'physical','each','KNOWN',
    p_quantity,1,p_quantity,1,0,1,p_quantity*125,1,'b2b00000-0000-4000-8000-000000000001',
    9223372036854775000,'inventory_movement','b2b00000-0000-4000-8000-000000000001',
    p_operation,'b2400000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000001');
end;
$function$;

select throws_ok($$select pg_temp.try_cost_snapshot('b2000000-0000-4000-8000-000000000001',
  'b2700000-0000-4000-8000-000000000002',1,'b2300000-0000-4000-8000-000000000001',
  'b2400000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000001',
  'b2100000-0000-4000-8000-000000000001')$$,'23514',null,'sale snapshot rejects a different product');
select throws_ok($$select pg_temp.try_cost_snapshot('b2000000-0000-4000-8000-000000000001',
  'b2700000-0000-4000-8000-000000000001',2,'b2300000-0000-4000-8000-000000000001',
  'b2400000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000001',
  'b2100000-0000-4000-8000-000000000001')$$,'23514',null,'sale snapshot rejects a quantity different from its sale line');
select throws_ok($$select pg_temp.try_cost_snapshot('b2000000-0000-4000-8000-000000000001',
  'b2700000-0000-4000-8000-000000000001',1,'b2300000-0000-4000-8000-000000000002',
  'b2400000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000001',
  'b2100000-0000-4000-8000-000000000001')$$,'23514',null,'sale snapshot rejects a different operation');
select throws_ok($$select pg_temp.try_cost_snapshot('b2000000-0000-4000-8000-000000000002',
  'b2700000-0000-4000-8000-000000000003',1,'b2300000-0000-4000-8000-000000000001',
  'b2400000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000003',
  'b2100000-0000-4000-8000-000000000001')$$,'23514',null,'sale snapshot rejects cross-shop source linkage');
select throws_ok($$select pg_temp.try_cost_movement('b2700000-0000-4000-8000-000000000001',-2,
  'b2300000-0000-4000-8000-000000000001')$$,'23514',null,'movement entry rejects a quantity different from its movement');
select throws_ok($$select pg_temp.try_cost_movement('b2700000-0000-4000-8000-000000000002',-1,
  'b2300000-0000-4000-8000-000000000001')$$,'23514',null,'movement entry rejects a different product');
select throws_ok($$select pg_temp.try_cost_movement('b2700000-0000-4000-8000-000000000001',-1,
  'b2300000-0000-4000-8000-000000000002')$$,'23514',null,'movement entry rejects a different operation');
select throws_ok($$select pg_temp.try_cost_snapshot('b2000000-0000-4000-8000-000000000001',
  'b2700000-0000-4000-8000-000000000001',1,'b2300000-0000-4000-8000-000000000001',
  'b2400000-0000-4000-8000-000000000001','b2200000-0000-4000-8000-000000000001',
  'b2100000-0000-4000-8000-000000000001','ESTIMATED')$$,'23514',null,'unapproved ESTIMATED state is rejected');

select throws_ok($$update private.inventory_cost_entries set value_minor_numerator=126
  where entry_id='b2600000-0000-4000-8000-000000000001'$$,'23514',null,'cost entry UPDATE is rejected by its trigger');
select throws_ok($$delete from private.inventory_cost_entries
  where entry_id='b2600000-0000-4000-8000-000000000001'$$,'23514',null,'cost entry DELETE is rejected by its trigger');
select throws_ok($$truncate private.inventory_cost_entries cascade$$,'23514',null,'cost entry TRUNCATE (even cascading) is rejected by its trigger');
select throws_ok($$update private.inventory_costing_activations set activated_at=now()
  where activation_id='b2100000-0000-4000-8000-000000000001'$$,'23514',null,'activation UPDATE is rejected by its trigger');
select throws_ok($$delete from private.inventory_costing_activations
  where activation_id='b2100000-0000-4000-8000-000000000001'$$,'23514',null,'activation DELETE is rejected by its trigger');
select throws_ok($$truncate private.inventory_costing_activations$$,'0A000',null,'activation TRUNCATE is denied by its dependent foreign key');

set local role authenticated;
select set_config('request.jwt.claim.sub','b2200000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"b2200000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::integer from private.inventory_cost_entries
  where shop_id='b2000000-0000-4000-8000-000000000001'),2,
  'Owner reads the matching cost snapshot and movement for own shop');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','b2200000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"b2200000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::integer from private.inventory_cost_entries
  where shop_id='b2000000-0000-4000-8000-000000000001'),0,
  'Worker cannot read an existing cost snapshot');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','b2200000-0000-4000-8000-000000000003',true);
select set_config('request.jwt.claims','{"sub":"b2200000-0000-4000-8000-000000000003","role":"authenticated","aud":"authenticated"}',true);
select is((select count(*)::integer from private.inventory_cost_entries),0,
  'Owner of another shop cannot read the cost snapshot');
reset role;

set local role anon;
select throws_ok($$select count(*) from private.inventory_cost_entries$$,'42501',null,
  'anonymous direct table read is denied');
reset role;

select * from finish();
rollback;
