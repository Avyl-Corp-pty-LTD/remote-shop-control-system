begin;
select no_plan();

select has_table('public','inventory_movements','one inventory movement ledger exists');
select has_table('public','inventory_conversions','conversion headers exist');
select has_table('public','conversion_lines','conversion source lines exist');
select has_table('public','stock_write_offs','write-off headers exist');
select has_table('public','stock_write_off_lines','write-off source lines exist');
select has_table('public','inventory_openings','opening headers exist');
select has_table('public','inventory_opening_lines','opening source lines exist');
select ok((select relrowsecurity from pg_class where oid='public.inventory_movements'::regclass),'ledger RLS is enabled');
select ok(exists(select 1 from pg_constraint where conrelid='public.inventory_movements'::regclass and conname='inventory_movements_one_source'),'exactly one typed source is checked');
select ok(exists(select 1 from pg_constraint where conrelid='public.inventory_movements'::regclass and conname='inventory_movements_sign'),'movement signs are constrained');
select ok(exists(select 1 from pg_constraint where conrelid='public.inventory_movements'::regclass and contype='f' and pg_get_constraintdef(oid) like 'FOREIGN KEY (product_id, shop_id, product_kind, unit_code)%'),'ledger product provenance is composite');
select ok(exists(select 1 from pg_constraint where conrelid='public.inventory_movements'::regclass and conname='inventory_movements_quantity_delta_check'),'zero movements are forbidden');
select ok((select column_default like '%gen_random_uuid%' from information_schema.columns where table_schema='public' and table_name='inventory_movements' and column_name='id'),'movement identity is server-generated');
select ok(exists(select 1 from pg_indexes where schemaname='public' and indexname like 'inventory_movement_%_source_uidx'),'source uniqueness indexes exist');
select ok(exists(select 1 from pg_trigger where tgname='inventory_movements_guard'),'typed movement write guard exists');
select ok(exists(select 1 from pg_trigger where tgname='inventory_movements_no_truncate'),'ledger truncate guard exists');
select ok(not exists (
  select 1 from (values
    ('inventory_movements','inventory_movements_guard'),
    ('purchases','purchases_guard'),('purchase_lines','purchase_lines_guard'),
    ('purchase_line_costs','purchase_line_costs_guard'),('receipts','receipts_guard'),
    ('receipt_lines','receipt_lines_guard'),('inventory_conversions','conversions_guard'),
    ('conversion_lines','conversion_lines_guard'),('stock_write_offs','write_offs_guard'),
    ('stock_write_off_lines','write_off_lines_guard'),('inventory_openings','openings_guard'),
    ('inventory_opening_lines','opening_lines_guard')
  ) expected(table_name,trigger_name)
  where not exists(select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid
    where c.relname=expected.table_name and t.tgname=expected.trigger_name
      and (t.tgtype & 16)=16 and (t.tgtype & 8)=8)
),'every authoritative fact table has row-level UPDATE and DELETE immutability guard');
select ok(not exists (
  select 1 from (values
    ('inventory_movements'),('purchases'),('purchase_lines'),('purchase_line_costs'),
    ('receipts'),('receipt_lines'),('inventory_conversions'),('conversion_lines'),
    ('stock_write_offs'),('stock_write_off_lines'),('inventory_openings'),('inventory_opening_lines')
  ) expected(table_name)
  where not exists(select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid
    where c.relname=expected.table_name and t.tgname=expected.table_name||'_no_truncate' and (t.tgtype & 32)=32)
),'every authoritative fact table has a statement-level TRUNCATE guard');
select ok(not has_table_privilege('authenticated','public.inventory_movements','insert'),'authenticated cannot insert ledger rows');
select ok(not has_table_privilege('anon','public.inventory_movements','select'),'anon cannot read ledger rows');
select ok(has_table_privilege('service_role','public.inventory_movements','select'),'service role has explicit ledger select');
select ok(not has_table_privilege('service_role','public.inventory_movements','insert'),'service role cannot insert ledger rows');
select ok(not exists (
  select 1 from unnest(array['inventory_movements','purchases','purchase_lines','purchase_line_costs','receipts','receipt_lines','inventory_conversions','conversion_lines','stock_write_offs','stock_write_off_lines','inventory_openings','inventory_opening_lines']) t(table_name)
  where has_table_privilege('service_role',format('public.%I',table_name),'insert')
     or has_table_privilege('service_role',format('public.%I',table_name),'update')
     or has_table_privilege('service_role',format('public.%I',table_name),'delete')
     or has_table_privilege('service_role',format('public.%I',table_name),'truncate')
),'service_role has no business mutation privilege on any authoritative inventory fact table');
select ok(exists(select 1 from pg_trigger where tgname='inventory_source_operation_guard' and tgdeferrable and tginitdeferred),'source checks are deferred');
select ok(exists(select 1 from pg_trigger where tgname='opening_earliest_guard' and tgdeferrable and tginitdeferred),'opening earliest-event check is deferred');
select ok(exists(select 1 from pg_constraint where conrelid='public.inventory_opening_lines'::regclass and contype='u' and pg_get_constraintdef(oid) like '%shop_id, product_id%'),'only one opening line per product/shop');
select ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name='products' and column_name in ('quantity_on_hand','stock_quantity')),'products have no mutable stock balance');
select ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('adjust_inventory','write_inventory_movement','execute_inventory_operation')),'no generic inventory writer exists');
select ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like '%local_fault%'),'production has no local fault RPC');
select ok(not exists(select 1 from pg_trigger where tgname like '%local_fault%'),'production has no local fault trigger');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid='public.inventory_opening_balance(jsonb)'::regprocedure),'typed opening RPC pins empty search path');
select ok((select prosecdef from pg_proc where oid='public.inventory_convert(jsonb)'::regprocedure),'conversion RPC is SECURITY DEFINER');
select ok((select pg_get_functiondef('public.inventory_write_off(jsonb)'::regprocedure) ~* 'if[[:space:]]+op\.actor_role[[:space:]]*<>[[:space:]]*''owner''[[:space:]]+then'),'canonical write-off RPC is Owner-only');
select ok((select pg_get_functiondef('public.inventory_convert(jsonb)'::regprocedure) ~* 'if[[:space:]]+op\.actor_role[[:space:]]*<>[[:space:]]*''owner''[[:space:]]+then'),'canonical conversion RPC is Owner-only');
select ok(to_regclass('public.inventory_balance_view') is not null,'derived inventory balance view exists');
select ok(to_regclass('public.inventory_movement_view') is not null,'movement view exists');
select ok(to_regclass('public.inventory_item_view') is not null,'inventory workflow picker exists');
select ok((select reloptions @> array['security_invoker=true'] from pg_class where oid='public.inventory_balance_view'::regclass),'balance view uses invoker security');
select ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name='inventory_movement_view' and column_name like '%cost%'),'movement view exposes no money');
select ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name='shop_catalogue_current' and column_name='quantity_on_hand'),'sale catalogue exposes no stock projection');

select * from finish();
rollback;
