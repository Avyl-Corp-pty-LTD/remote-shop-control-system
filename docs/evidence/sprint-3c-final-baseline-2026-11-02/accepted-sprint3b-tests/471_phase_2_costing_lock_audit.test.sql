begin;
select no_plan();

-- These assertions freeze the writers' product lock modes. Batch 1B amended the two writers that
-- took products FOR SHARE (sale.create, inventory.write_off) to FOR UPDATE on first access.
select ok(position('p.id=product_id for update;' in pg_get_functiondef('public.create_sale(jsonb)'::regprocedure))>0
  and position('p.id=product_id for share;' in pg_get_functiondef('public.create_sale(jsonb)'::regprocedure))=0,
  'sale.create serializes products with FOR UPDATE');
select ok(position('perform private.inventory_lock_products(shop,ids,''update'')' in
  pg_get_functiondef('public.purchase_receive(jsonb)'::regprocedure))>0,
  'purchase.receive serializes products with FOR UPDATE');
select ok(position('perform private.inventory_lock_products(shop,ids,''update'')' in
  pg_get_functiondef('private.purchase_record_emergency_v2(jsonb)'::regprocedure))>0,
  'purchase.record_emergency serializes products with FOR UPDATE');
select ok(position('perform private.inventory_lock_products(shop,ids,''update'')' in
  pg_get_functiondef('public.inventory_opening_balance(jsonb)'::regprocedure))>0,
  'inventory.opening_balance serializes products with FOR UPDATE');
select ok(position('perform private.inventory_lock_products(shop,ids,''update'')' in
  pg_get_functiondef('public.inventory_convert(jsonb)'::regprocedure))>0,
  'inventory.convert serializes input and output products with FOR UPDATE');
select ok(position('perform private.inventory_lock_products(shop,ids,''update'')' in
  pg_get_functiondef('public.inventory_write_off(jsonb)'::regprocedure))>0,
  'inventory.write_off serializes products with FOR UPDATE');
select ok(position('order by p.id for update' in
  pg_get_functiondef('public.stock_reconciliation_decide(jsonb)'::regprocedure))>0,
  'stock.reconciliation_decide locks products in sorted order FOR UPDATE');
select ok(position('inventory_lock_products(shop,product_ids,''update'')' in
  pg_get_functiondef('public.correct_sale(jsonb)'::regprocedure))>0,
  'sale correction locks affected products FOR UPDATE');
select ok(position('inventory_lock_products(target_shop,product_ids,''update'')' in
  pg_get_functiondef('private.sale_refund_complete(uuid,uuid,uuid,text)'::regprocedure))>0,
  'refund completion locks restored-stock products FOR UPDATE');
select ok(position('order by 1' in
  pg_get_functiondef('private.inventory_lock_products(uuid,uuid[],text)'::regprocedure))>0,
  'shared inventory product lock helper uses deterministic UUID order');

select * from finish();
rollback;
